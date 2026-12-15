#include <algorithm>
#include <array>
#include <cerrno>
#include <charconv>
#include <cctype>
#include <csignal>
#include <cstdint>
#include <cstdlib>
#include <deque>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include <fcntl.h>
#include <netinet/in.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <unistd.h>

#include <nlohmann/json.hpp>
#include "scheduler.hpp"

namespace fs = std::filesystem;
using Json = nlohmann::json;

namespace {

volatile std::sig_atomic_t stopping = 0;
constexpr std::array<std::string_view, 5> conditions = {"baseline","load","wide","nice10","nice19"};

bool valid_case(const std::string& name) {
    if (name == "fixture" || name == "migrate") return true;
    for (const auto mode : conditions) {
        if (name == mode || name == "replay-" + std::string(mode)) return true;
        for (int round = 1; round <= 5; ++round)
            if (name == "replay-r" + std::to_string(round) + "-" + std::string(mode)) return true;
    }
    return false;
}

void stop_server(int)
{
    stopping = 1;
}

int parse_port(std::string_view text)
{
    int port = 0;
    const auto parsed = std::from_chars(text.data(), text.data() + text.size(), port);
    if (parsed.ec != std::errc{} || parsed.ptr != text.data() + text.size() ||
        port < 1024 || port > 65535)
        throw std::runtime_error("Use a port between 1024 and 65535.");
    return port;
}

struct Request {
    std::string method;
    std::string path;
    std::map<std::string, std::string> headers;
    std::string body;
};

std::optional<Request> read_request(int client)
{
    constexpr std::size_t max_headers = 8192;
    constexpr std::size_t max_body = 1024;
    std::string input;
    char buffer[2048];
    auto end = std::string::npos;
    while ((end = input.find("\r\n\r\n")) == std::string::npos) {
        const auto count = recv(client, buffer, sizeof(buffer), 0);
        if (count <= 0) return std::nullopt;
        input.append(buffer, static_cast<std::size_t>(count));
        if (input.size() > max_headers + max_body + 4) return std::nullopt;
    }
    if (end > max_headers) return std::nullopt;

    Request request;
    std::istringstream lines(input.substr(0, end));
    std::string line, version, extra;
    if (!std::getline(lines, line)) return std::nullopt;
    std::istringstream first(line);
    if (!(first >> request.method >> request.path >> version) || (first >> extra) ||
        version != "HTTP/1.1")
        return std::nullopt;

    while (std::getline(lines, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        const auto colon = line.find(':');
        if (colon == std::string::npos || colon == 0) return std::nullopt;
        auto name = line.substr(0, colon);
        if (std::any_of(name.begin(), name.end(), [](unsigned char c) {
                return !std::isalnum(c) && c != '-';
            }))
            return std::nullopt;
        std::transform(name.begin(), name.end(), name.begin(),
                       [](unsigned char c) { return std::tolower(c); });
        const auto begin = line.find_first_not_of(" \t", colon + 1);
        const auto last = line.find_last_not_of(" \t");
        const auto value = begin == std::string::npos ? "" : line.substr(begin, last - begin + 1);
        if (!request.headers.emplace(name, value).second) return std::nullopt;
    }

    if (request.headers.count("transfer-encoding")) return std::nullopt;
    std::size_t size = 0;
    const auto length = request.headers.find("content-length");
    if (length != request.headers.end()) {
        const auto& value = length->second;
        const auto parsed = std::from_chars(value.data(), value.data() + value.size(), size);
        if (parsed.ec != std::errc{} || parsed.ptr != value.data() + value.size() || size > max_body)
            return std::nullopt;
    }
    const auto start = end + 4;
    while (input.size() - start < size) {
        const auto count = recv(client, buffer, sizeof(buffer), 0);
        if (count <= 0) return std::nullopt;
        input.append(buffer, static_cast<std::size_t>(count));
    }
    request.body = input.substr(start, size);
    return request;
}

bool send_all(int client, std::string_view data)
{
    while (!data.empty()) {
        const auto count = send(client, data.data(), data.size(), MSG_NOSIGNAL);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return false;
        data.remove_prefix(static_cast<std::size_t>(count));
    }
    return true;
}

void respond(int client, std::string_view status, std::string_view type,
             std::string_view body, std::string_view csp)
{
    const std::string headers = "HTTP/1.1 " + std::string(status) +
        "\r\nContent-Type: " + std::string(type) +
        "\r\nContent-Length: " + std::to_string(body.size()) +
        "\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff"
        "\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: " +
        std::string(csp) + "\r\n\r\n";
    if (send_all(client, headers)) send_all(client, body);
}

constexpr std::string_view app_policy =
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
constexpr std::string_view report_policy =
    "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'";

void reply_json(int client, std::string_view status, const Json& object)
{
    const auto body = object.dump(-1, ' ', false, Json::error_handler_t::replace);
    respond(client, status, "application/json; charset=utf-8", body, app_policy);
}

void send_file(int client, const fs::path& path, std::string_view type,
               std::string_view policy = app_policy)
{
    std::ifstream file(path, std::ios::binary);
    if (!file) {
        reply_json(client, "404 Not Found", {{"error", "File not found."}});
        return;
    }
    std::ostringstream data;
    data << file.rdbuf();
    respond(client, "200 OK", type, data.str(), policy);
}

std::string log_tail(const fs::path& file)
{
    std::ifstream input(file, std::ios::binary | std::ios::ate);
    if (!input) return {};
    const auto size = static_cast<std::streamoff>(input.tellg());
    input.seekg(std::max<std::streamoff>(0, size - 4000));
    std::ostringstream output;
    output << input.rdbuf();
    return output.str();
}

struct Job {
    fs::path folder;
    std::string condition;
    pid_t pid = -1;
    std::string state = "running";
    Json summary;
    std::string error;
    std::streamoff offset = 0;
    std::size_t event_count = 0;
    std::size_t sample_count = 0;
    Json target_tid;
    std::deque<Json> recent;

    fs::path output() const { return folder / "result"; }
    std::size_t line_number = 0;
    fs::path recording() const {
        if (fixture()) return "fixtures/example.jsonl";
        if (condition.rfind("replay-", 0) == 0 && valid_case(condition)) {
            auto run = condition.substr(7);
            if (run.front() != 'r') run = "r1-" + run;
            return fs::path("experiments/trials") / run / "events.jsonl";
        }
        return {};
    }
    bool fixture() const { return condition == "fixture"; }
};

Job start_job(const std::string& condition)
{
    fs::create_directories("runs");
    char directory[] = "runs/web-XXXXXX";
    if (!mkdtemp(directory)) throw std::runtime_error("Cannot create an experiment folder.");

    Job job;
    job.folder = directory;
    job.condition = condition;
    const auto log = job.folder / "run.log";
    const auto output = job.output();
    const int fd = open(log.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (fd < 0) throw std::runtime_error("Cannot open the experiment log.");

    const auto recording = job.recording();
    job.pid = fork();
    if (job.pid == 0) {
        if (dup2(fd, STDOUT_FILENO) < 0 || dup2(fd, STDERR_FILENO) < 0) _exit(126);
        close(fd);
        if (!recording.empty()) {
            execl("./build/schedlens-analyze", "schedlens-analyze", "report",
                  recording.c_str(), "--out", output.c_str(), nullptr);
        } else {
            execl("/bin/bash", "bash", "run-one.sh", condition.c_str(), output.c_str(), nullptr);
        }
        _exit(127);
    }
    close(fd);
    if (job.pid < 0) throw std::runtime_error("Cannot launch the experiment.");
    return job;
}

void read_events(Job& job)
{
    auto path = job.output() / "events.jsonl";
    if (!job.recording().empty()) path = job.recording();
    else if (!fs::exists(path)) path = job.output() / "events.partial";

    std::ifstream input(path, std::ios::binary);
    if (!input) return;
    input.seekg(job.offset);
    std::string line;
    while (std::getline(input, line)) {
        if (input.eof()) break; // The collector may still be writing this record.
        job.offset = input.tellg();
        ++job.line_number;
        auto row = Json::parse(line, nullptr, false);
        if (!row.is_object()) continue;

        const auto type = row.value("type", std::string{});
        if (type == "ready") {
            job.target_tid = row.value("tid", Json{});
            continue;
        }
        if (type == "stats") continue;
        ++job.event_count;
        if (type == "sample") ++job.sample_count;

        if (!job.fixture() && type == "switch" && !job.target_tid.is_null() &&
            row.value("next", Json{}) != job.target_tid &&
            row.value("prev", Json{}) != job.target_tid)
            continue;
        row["line"] = job.line_number;
        if (row.contains("ns")) row["timestamp_ns"] = row["ns"].dump();
        if (type == "sample" && row.contains("start_ns") && row.contains("ns")) {
            const auto start = row["start_ns"].get<std::uint64_t>();
            const auto end = row["ns"].get<std::uint64_t>();
            if (end >= start) row["delay_ns"] = end - start;
        }
        if (job.recent.size() == 18) job.recent.pop_front();
        job.recent.push_back(std::move(row));
    }
}

void refresh(Job& job)
{
    if (job.pid < 0) return;

    int status = 0;
    const auto completed = waitpid(job.pid, &status, WNOHANG);
    if (completed < 0) {
        if (errno == EINTR) return;
        job.pid = -1;
        job.state = "failed";
        job.error = "Cannot check the experiment process.";
        return;
    }
    if (completed > 0) job.pid = -1;
    read_events(job);
    if (!completed) return;

    if (WIFEXITED(status) && WEXITSTATUS(status) == 0) {
        std::ifstream input(job.output() / "summary.json");
        if (input && fs::is_regular_file(job.output() / "report.html")) {
            job.summary = Json::parse(input, nullptr, false);
            if (job.summary.is_object()) {
                job.state = "done";
                return;
            }
        }
    }
    job.state = "failed";
    const auto run_log = log_tail(job.folder / "run.log");
    const auto collector_log = log_tail(job.output() / "collector.log");
    job.error = run_log + collector_log;
    if (job.error.empty()) job.error = "The experiment exited before generating a report.";
}

Json job_status(std::optional<Job>& current)
{
    if (!current) return {{"state", "idle"}};
    auto& job = *current;
    refresh(job);
    Json result = {
        {"state", job.state}, {"condition", job.condition}, {"tid", job.target_tid},
        {"events", job.event_count}, {"samples", job.sample_count}, {"recent", job.recent},
        {"folder", job.output().string()}
    };
    if (job.state == "done") {
        result["summary"] = job.summary;
        result["report"] = "/report/" + job.folder.filename().string() + "/report.html";
    }
    if (job.state == "failed") result["error"] = job.error;
    return result;
}

Json run_lesson(const Json& body)
{
    const auto& jobs = body.at("tasks");
    if (!jobs.is_array() || jobs.size() != 3) throw std::invalid_argument("需要 A、B、C 三个任务");
    auto integer = [](const Json& value) {
        if (!value.is_number_integer() || value < 0 || value > 12)
            throw std::invalid_argument("参数应为范围内的整数");
        return value.get<int>();
    };
    std::array<lesson::Task, 3> tasks{};
    for (int i = 0; i < 3; ++i) {
        const auto& row = jobs.at(i);
        tasks[i] = {integer(row.at("arrival")), integer(row.at("burst")), integer(row.at("priority"))};
    }
    const auto result = lesson::simulate(tasks, body.at("mode").get<std::string>(), integer(body.at("quantum")));
    Json frames = Json::array(), metrics = Json::array();
    for (const auto& step : result.frames)
        frames.push_back({{"running", step.running}, {"waiting", step.waiting},
                          {"remaining", step.remaining}, {"reason", step.reason}});
    for (int i = 0; i < 3; ++i) {
        int turnaround = result.finish[i] - tasks[i].arrival;
        metrics.push_back({{"response", result.first[i] - tasks[i].arrival},
                           {"finish", result.finish[i]}, {"turnaround", turnaround},
                           {"wait", turnaround - tasks[i].burst}});
    }
    return {{"frames", frames}, {"metrics", metrics}};
}

// The browser receives only the checked-in trials, never arbitrary local paths.
std::string read_text(const fs::path& file) {
    std::ifstream input(file, std::ios::binary);
    if (!input) throw std::runtime_error("Missing experiment input");
    std::ostringstream data;
    data << input.rdbuf();
    return data.str();
}

Json teaching_data() {
    Json data;
    for (const auto mode : conditions) {
        for (int round = 1; round <= 5; ++round) {
            const auto key = "r" + std::to_string(round) + "-" + std::string(mode);
            const auto dir = fs::path("experiments/trials") / key;
            data[key] = {{"raw",read_text(dir/"events.jsonl")},
                         {"csv",read_text(dir/"samples.csv")},
                         {"config",Json::parse(read_text(dir/"config.json"))}};
        }
    }
    data["fixture"] = {{"raw",read_text("fixtures/example.jsonl")},{"config",Json::object()}};
    data["source"] = read_text("include/scheduler.hpp");
    return data;
}

void handle(int client, const Request& request, int port, std::optional<Job>& current)
{
    const auto host = request.headers.find("host");
    const auto suffix = ":" + std::to_string(port);
    if (host == request.headers.end() ||
        (host->second != "127.0.0.1" + suffix && host->second != "localhost" + suffix)) {
        reply_json(client, "403 Forbidden", {{"error", "Use the local dashboard address."}});
        return;
    }

    if (request.method == "GET") {
        if (request.path == "/" || request.path == "/index.html")
            send_file(client, "web/index.html", "text/html; charset=utf-8",
                      "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
        else if (request.path == "/api/archive") {
            try {
                static const Json archive = teaching_data();
                reply_json(client,"200 OK",archive);
            } catch (const std::exception&) {
                reply_json(client,"500 Internal Server Error",{{"error","Check experiment files"}});
            }
        } else if (request.path == "/studio.css")
            send_file(client,"web/studio.css","text/css; charset=utf-8");
        else if (request.path == "/model.js")
            send_file(client,"web/offline/model.js","text/javascript; charset=utf-8");
        else if (request.path == "/trace.js" || request.path == "/studio.js" ||
                 request.path == "/analysis.js" || request.path == "/workshop.js")
            send_file(client,"web"+request.path,"text/javascript; charset=utf-8");
        else if (request.path == "/classic.html")
            send_file(client, "web/classic/index.html", "text/html; charset=utf-8");
        else if (request.path == "/style.css")
            send_file(client, "web/classic/style.css", "text/css; charset=utf-8");
        else if (request.path == "/course.js")
            send_file(client, "web/classic/course.js", "text/javascript; charset=utf-8");
        else if (request.path == "/audit.csv")
            send_file(client, "experiments/repetitions/audit.csv", "text/plain; charset=utf-8");
        else if (request.path == "/lesson.js")
            send_file(client, "web/classic/lesson.js", "text/javascript; charset=utf-8");
        else if (request.path == "/scheduler.hpp")
            send_file(client, "include/scheduler.hpp", "text/plain; charset=utf-8");
        else if (request.path == "/trials.csv")
            send_file(client, "experiments/repetitions/trials.csv", "text/plain; charset=utf-8");
        else if (request.path == "/app.js")
            send_file(client, "web/classic/app.js", "text/javascript; charset=utf-8");
        else if (request.path == "/icon.svg")
            send_file(client, "web/icon.svg", "image/svg+xml");
        else if (request.path == "/api/status")
            reply_json(client, "200 OK", job_status(current));
        else if (request.path.rfind("/report/web-", 0) == 0 && request.path.size() >= 18 &&
                 std::all_of(request.path.begin() + 12, request.path.begin() + 18,
                             [](unsigned char c) { return std::isalnum(c); })) {
            const auto result = fs::path("runs") / request.path.substr(8, 10) / "result";
            const auto file = request.path.substr(18);
            if (file.empty() || file == "/report.html")
                send_file(client, result / "report.html", "text/html; charset=utf-8", report_policy);
            else if ((file == "/events.jsonl" || file == "/config.json") && current &&
                     current->state == "done" && current->output() == result)
                send_file(client, result / file.substr(1), "text/plain; charset=utf-8");
            else if (file == "/samples.csv" || file == "/summary.json")
                send_file(client, result / file.substr(1), file == "/samples.csv" ?
                          "text/csv; charset=utf-8" : "application/json; charset=utf-8");
            else reply_json(client, "404 Not Found", {{"error", "File not found."}});
        } else
            reply_json(client, "404 Not Found", {{"error", "Page not found."}});
        return;
    }

    if (request.method != "POST" || (request.path != "/api/runs" && request.path != "/api/simulate")) {
        reply_json(client, "405 Method Not Allowed", {{"error", "Unsupported request."}});
        return;
    }
    const auto origin = request.headers.find("origin");
    const auto content = request.headers.find("content-type");
    if (origin == request.headers.end() || origin->second != "http://" + host->second ||
        content == request.headers.end() || content->second != "application/json") {
        reply_json(client, "403 Forbidden", {{"error", "Start runs from the dashboard."}});
        return;
    }

    const auto body = Json::parse(request.body, nullptr, false);
    if (request.path == "/api/simulate") {
        try {
            reply_json(client, "200 OK", run_lesson(body));
        } catch (const Json::exception&) {
            reply_json(client, "400 Bad Request", {{"error", "请填写三个任务的完整参数"}});
        } catch (const std::invalid_argument& error) {
            reply_json(client, "400 Bad Request", {{"error", error.what()}});
        }
        return;
    }
    if (!body.is_object() || !body.contains("case") || !body["case"].is_string()) {
        reply_json(client, "400 Bad Request", {{"error", "Choose an experiment condition."}});
        return;
    }
    const auto condition = body["case"].get<std::string>();
    if (!valid_case(condition)) {
        reply_json(client, "400 Bad Request", {{"error", "Unknown experiment condition."}});
        return;
    }
    if (current) refresh(*current);
    if (current && current->pid >= 0) {
        reply_json(client, "409 Conflict", {{"error", "An experiment is already running."}});
        return;
    }
    current = start_job(condition);
    reply_json(client, "202 Accepted", job_status(current));
}

void serve(int port)
{
    const int listener = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (listener < 0) throw std::runtime_error("Cannot create the dashboard socket.");
    int enabled = 1;
    setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &enabled, sizeof(enabled));
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_port = htons(static_cast<unsigned short>(port));
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (bind(listener, reinterpret_cast<sockaddr*>(&address), sizeof(address)) < 0 ||
        listen(listener, 12) < 0) {
        close(listener);
        throw std::runtime_error("Cannot listen on 127.0.0.1:" + std::to_string(port) +
                                 ". Choose a different port.");
    }

    struct sigaction action{};
    action.sa_handler = stop_server;
    sigemptyset(&action.sa_mask);
    sigaction(SIGINT, &action, nullptr);
    sigaction(SIGTERM, &action, nullptr);
    std::cout << "SchedLens dashboard: http://127.0.0.1:" << port << "/\n" << std::flush;

    std::optional<Job> current;
    // Use a short wait so completed child processes are reaped even without an open browser.
    while (!stopping) {
        if (current) refresh(*current);
        fd_set listening;
        FD_ZERO(&listening);
        FD_SET(listener, &listening);
        timeval wait{0, 500000};
        if (select(listener + 1, &listening, nullptr, nullptr, &wait) <= 0) continue;

        const int client = accept4(listener, nullptr, nullptr, SOCK_CLOEXEC);
        if (client < 0) continue;
        const timeval timeout{1, 0};
        setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
        setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
        try {
            const auto request = read_request(client);
            if (request) handle(client, *request, port, current);
            else reply_json(client, "400 Bad Request", {{"error", "Invalid HTTP request."}});
        } catch (const std::exception& error) {
            reply_json(client, "500 Internal Server Error", {{"error", error.what()}});
        }
        close(client);
    }
    close(listener);
    if (current && current->pid >= 0) {
        kill(current->pid, SIGTERM);
        while (waitpid(current->pid, nullptr, 0) < 0 && errno == EINTR) {}
    }
}

} // namespace

int main(int argc, char* argv[])
{
    try {
        if (argc > 2) throw std::runtime_error("Usage: ./build/schedlens-web [port]");
        if (geteuid() == 0)
            throw std::runtime_error("Run the dashboard as your regular Ubuntu user.");
        const int port = argc == 2 ? parse_port(argv[1]) : 8765;
        if (!fs::is_regular_file("web/index.html") || !fs::is_regular_file("web/classic/index.html") || !fs::is_regular_file("run-one.sh") ||
            access("build/schedlens-analyze", X_OK) != 0)
            throw std::runtime_error("Run make web and start the dashboard from the project directory.");
        serve(port);
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
