#include <nlohmann/json.hpp>

#include <atomic>
#include <array>
#include <cerrno>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <exception>
#include <filesystem>
#include <fstream>
#include <future>
#include <iostream>
#include <sched.h>
#include <stdexcept>
#include <string>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <thread>
#include <time.h>
#include <unistd.h>
#include <utility>
#include <vector>

using Json = nlohmann::json;
namespace fs = std::filesystem;

constexpr int sleep_ms = 20;
constexpr int iterations_per_unit = 10000;

struct Condition {
    std::string name;
    int target_cpu_count;
    int competitor_count;
    int target_nice;
};

Condition choose_condition(const std::string &name)
{
    if (name == "baseline") return {name, 1, 0, 0};
    if (name == "load")     return {name, 1, 2, 0};
    if (name == "migrate")  return {name, 2, 0, 0};
    if (name == "wide")     return {name, 2, 2, 0};
    if (name == "nice10")   return {name, 1, 2, 10};
    if (name == "nice19")   return {name, 1, 2, 19};
    throw std::runtime_error("Unknown case: " + name);
}

std::runtime_error syscall_error(const char *operation)
{
    return std::runtime_error(std::string(operation) + ": " + std::strerror(errno));
}

std::vector<int> read_affinity()
{
    cpu_set_t mask;
    CPU_ZERO(&mask);
    if (sched_getaffinity(0, sizeof(mask), &mask) != 0)
        throw syscall_error("sched_getaffinity");

    std::vector<int> cpus;
    for (int cpu = 0; cpu < CPU_SETSIZE; ++cpu) {
        if (CPU_ISSET(cpu, &mask))
            cpus.push_back(cpu);
    }
    return cpus;
}

void bind_current_thread(const std::vector<int> &cpus)
{
    cpu_set_t mask;
    CPU_ZERO(&mask);
    for (int cpu : cpus)
        CPU_SET(cpu, &mask);
    if (sched_setaffinity(0, sizeof(mask), &mask) != 0)
        throw syscall_error("sched_setaffinity");
    if (read_affinity() != cpus)
        throw std::runtime_error("Actual CPU affinity differs from the requested set");
}

int read_nice()
{
    errno = 0;
    const int value = getpriority(PRIO_PROCESS, 0);
    if (errno != 0)
        throw syscall_error("getpriority");
    return value;
}

std::int64_t monotonic_ns()
{
    timespec now{};
    if (clock_gettime(CLOCK_MONOTONIC, &now) != 0)
        throw syscall_error("clock_gettime");
    return now.tv_sec * INT64_C(1000000000) + now.tv_nsec;
}

std::int64_t thread_cpu_ns()
{
    timespec now{};
    if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &now) != 0)
        throw syscall_error("thread CPU clock");
    return now.tv_sec * INT64_C(1000000000) + now.tv_nsec;
}

void do_one_work_unit()
{
    volatile std::uint64_t value = 1;
    for (int i = 0; i < iterations_per_unit; ++i)
        value = value * 1664525u + 1013904223u;
}

class Competitors {
public:
    Json add(int cpu)
    {
        std::promise<Json> prepared;
        auto ready = prepared.get_future();
        const auto index = threads.size();
        threads.emplace_back([this, cpu, index, info = std::move(prepared)]() mutable {
            try {
                bind_current_thread({cpu});
                const int nice = read_nice();
                if (nice != 0)
                    throw std::runtime_error("Competitor must start with nice 0");

                info.set_value({{"tid", syscall(SYS_gettid)},
                                {"actual_cpus", read_affinity()}, {"actual_nice", nice}});
            } catch (...) {
                info.set_exception(std::current_exception());
                return;
            }

            while (!started.load() && !stopped.load())
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
            try {
                const auto begin = thread_cpu_ns();
                while (!stopped.load()) do_one_work_unit();
                cpu_times.at(index) = thread_cpu_ns() - begin;
            } catch (...) {
                // A missing clock must never look like zero CPU use.
                cpu_times.at(index) = -1;
            }
        });
        return ready.get();
    }

    void start()
    {
        started.store(true);
    }

    void finish()
    {
        stopped.store(true);
        for (auto &thread : threads) {
            if (thread.joinable())
                thread.join();
        }
    }

    // Only read after all workers have joined. All presets use at most two.
    std::array<std::int64_t, 2> cpu_times{};

    ~Competitors()
    {
        finish();
    }

private:
    std::atomic<bool> started{false};
    std::atomic<bool> stopped{false};
    std::vector<std::thread> threads;
};

void write_config(const fs::path &out, const Json &config)
{
    const auto temporary = out / "config.json.tmp";
    std::ofstream file(temporary);
    file << config.dump(2) << '\n';
    file.close();
    if (!file)
        throw std::runtime_error("Cannot write " + temporary.string());
    fs::rename(temporary, out / "config.json");
}

void wait_for_start(const fs::path &out, const fs::path &start_file, long tid)
{
    if (start_file.empty()) {
        std::string line;
        if (!std::getline(std::cin, line))
            throw std::runtime_error("Press Enter in this terminal after the collector attaches");
        return;
    }
    if (fs::exists(start_file))
        throw std::runtime_error("Use a new start file");

    const auto temporary = out / "tid.txt.tmp";
    std::ofstream file(temporary);
    file << tid << '\n';
    file.close();
    if (!file)
        throw std::runtime_error("Cannot write " + temporary.string());
    fs::rename(temporary, out / "tid.txt");

    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(20);
    while (!fs::exists(start_file)) {
        if (std::chrono::steady_clock::now() >= deadline)
            throw std::runtime_error("Timed out waiting for " + start_file.string());
        std::this_thread::sleep_for(std::chrono::milliseconds(25));
    }
}

void run_lab(const Condition &condition, int seconds, const fs::path &out,
             const fs::path &start_file)
{
    if (!fs::is_directory(out) || fs::exists(out / "config.json"))
        throw std::runtime_error("Create a fresh output directory for this run");

    const auto available = read_affinity();
    if (available.size() < static_cast<std::size_t>(condition.target_cpu_count))
        throw std::runtime_error("Not enough available CPUs for " + condition.name);

    const int cpu_a = available.front();
    const std::vector<int> wanted(available.begin(),
                                  available.begin() + condition.target_cpu_count);
    const bool move = condition.name == "migrate";
    bind_current_thread(move ? std::vector<int>{cpu_a} : wanted);

    Competitors competitors;
    Json competitor_info = Json::array();
    for (int i = 0; i < condition.competitor_count; ++i)
        competitor_info.push_back(competitors.add(cpu_a));

    // Workers inherit nice from the creating thread, so set target nice after they exist.
    if (setpriority(PRIO_PROCESS, 0, condition.target_nice) != 0)
        throw syscall_error("setpriority");
    const int actual_nice = read_nice();
    if (actual_nice != condition.target_nice)
        throw std::runtime_error("Actual nice differs from requested nice");

    const long tid = syscall(SYS_gettid);
    if (tid <= 0)
        throw syscall_error("gettid");
    Json config = {{"case", condition.name}, {"seconds", seconds}, {"sleep_ms", sleep_ms},
                   {"available_cpus", available}, {"cpu_a", cpu_a}, {"target_tid", tid},
                   {"target_cpus", wanted}, {"actual_target_cpus", read_affinity()},
                   {"requested_nice", condition.target_nice}, {"actual_nice", actual_nice},
                   {"competitor_count", competitor_info.size()}, {"competitors", competitor_info}};
    write_config(out, config);

    std::cout << "target_tid=" << tid << std::endl;
    wait_for_start(out, start_file, tid);

    // The collector recognizes this local thread at the getpid tracepoint.
    syscall(SYS_getpid);
    const auto start = monotonic_ns();
    const auto deadline = start + seconds * INT64_C(1000000000);
    const auto cpu_begin = thread_cpu_ns();
    auto moves = Json::array();
    std::size_t current = 0;
    competitors.start();

    std::uint64_t work_units = 0;
    while (monotonic_ns() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(sleep_ms));
        if (monotonic_ns() >= deadline)
            break;
        do_one_work_unit();
        ++work_units;
        // Separate intervention, never included in the five-condition batch.
        if (move && work_units % 10 == 0) {
            const auto before = monotonic_ns();
            const auto next = 1 - current;
            bind_current_thread({wanted[next]});
            const int actual = sched_getcpu();
            if (actual != wanted[next]) throw std::runtime_error("CPU move not confirmed");
            moves.push_back({{"from", wanted[current]}, {"to", actual},
                             {"start_ns", before}, {"end_ns", monotonic_ns()}});
            current = next;
        }
    }
    const auto cpu_used = thread_cpu_ns() - cpu_begin;
    const auto finish = monotonic_ns();
    competitors.finish();

    config["window_start_ns"] = start;
    config["window_end_ns"] = finish;
    config["wall_seconds"] = (finish - start) / 1e9;
    config["target_cpu_ns"] = cpu_used;
    for (std::size_t i = 0; i < competitor_info.size(); ++i) {
        if (competitors.cpu_times[i] < 0) throw std::runtime_error("Missing competitor CPU time");
        config["competitors"][i]["cpu_ns"] = competitors.cpu_times[i];
    }
    if (move) {
        config["affinity_steps"] = moves;
        config["final_target_cpus"] = read_affinity();
    }
    config["work_units"] = work_units;
    write_config(out, config);
    std::cout << "done work_units=" << work_units << '\n';
}

int main(int argc, char *argv[])
{
    if ((argc != 7 && argc != 9) || std::string(argv[1]) != "--case" ||
        std::string(argv[3]) != "--seconds" || std::string(argv[5]) != "--out" ||
        (argc == 9 && (std::string(argv[7]) != "--start-file" || !*argv[8]))) {
        std::cerr << "Usage: schedlens-lab --case CASE --seconds SECONDS --out DIR [--start-file FILE]\n";
        return 1;
    }

    try {
        const std::string duration = argv[4];
        std::size_t consumed = 0;
        const int seconds = std::stoi(duration, &consumed);
        if (consumed != duration.size() || seconds < 1 || seconds > 60)
            throw std::runtime_error("Seconds must be an integer from 1 to 60");
        const fs::path start_file = argc == 9 ? fs::path(argv[8]) : fs::path{};
        run_lab(choose_condition(argv[2]), seconds, argv[6], start_file);
    } catch (const std::exception &error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
    return 0;
}
