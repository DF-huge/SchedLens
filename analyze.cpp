#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <sstream>
#include <iostream>
#include <iterator>
#include <map>
#include <optional>
#include <set>
#include <stdexcept>
#include <string>
#include <tuple>
#include <unordered_map>
#include <vector>
#include <cassert>

using Json = nlohmann::json;
using Nanoseconds = long long;

struct Wakeup {
    Nanoseconds ns;
    std::size_t line;
};

struct Window {
    std::optional<Nanoseconds> start;
    std::optional<Nanoseconds> end;

    bool contains(Nanoseconds wake, Nanoseconds run) const
    {
        return !start || (wake >= *start && run <= *end);
    }
};

Window read_window(const std::filesystem::path &input)
{
    const auto path = input.parent_path() / "config.json";
    if (!std::filesystem::exists(path))
        return {};

    std::ifstream file(path);
    if (!file)
        throw std::runtime_error("Cannot open " + path.string());

    const auto config = Json::parse(file);
    if (!config.contains("window_start_ns") && !config.contains("window_end_ns"))
        return {};

    const auto start = config.at("window_start_ns").get<Nanoseconds>();
    const auto end = config.at("window_end_ns").get<Nanoseconds>();
    if (start < 0 || end < start)
        throw std::runtime_error("Invalid time window in " + path.string());
    return {start, end};
}

std::optional<Nanoseconds> nearest_rank(std::vector<Nanoseconds> values, int percent)
{
    if (values.empty() || percent < 1 || percent > 100)
        return std::nullopt;
    std::sort(values.begin(), values.end());
    const auto rank = static_cast<std::size_t>(
        std::ceil((percent / 100.0) * values.size()));
    return values[rank - 1];
}

Json make_summary(const std::vector<Nanoseconds> &latencies)
{
    constexpr Nanoseconds limits[] = {10000, 50000, 100000, 500000, 1000000};
    std::size_t counts[6] = {};
    long double total = 0;
    for (const auto ns : latencies) {
        total += ns;
        const auto bucket = std::lower_bound(std::begin(limits), std::end(limits), ns);
        ++counts[bucket - std::begin(limits)];
    }

    Json histogram = Json::array();
    for (std::size_t i = 0; i < 5; ++i)
        histogram.push_back({{"upper_ns", limits[i]}, {"count", counts[i]}});
    histogram.push_back({{"upper_ns", nullptr}, {"count", counts[5]}});

    Json summary = {{"n", latencies.size()}, {"min_ns", nullptr}, {"max_ns", nullptr},
                    {"mean_ns", nullptr}, {"p50_ns", nullptr}, {"p95_ns", nullptr},
                    {"p99_ns", nullptr}, {"histogram", histogram}};
    if (!latencies.empty()) {
        const auto range = std::minmax_element(latencies.begin(), latencies.end());
        summary["min_ns"] = *range.first;
        summary["max_ns"] = *range.second;
        summary["mean_ns"] = static_cast<double>(total / latencies.size());
        summary["p50_ns"] = *nearest_rank(latencies, 50);
        summary["p95_ns"] = *nearest_rank(latencies, 95);
        summary["p99_ns"] = *nearest_rank(latencies, 99);
    }
    return summary;
}

namespace fs = std::filesystem;

std::string escaped_html(const std::string &text)
{
    std::string result;
    for (char ch : text) {
        switch (ch) {
        case '&': result += "&amp;"; break;
        case '<': result += "&lt;"; break;
        case '>': result += "&gt;"; break;
        case '"': result += "&quot;"; break;
        case '\'': result += "&#39;"; break;
        default: result += ch; break;
        }
    }
    return result;
}

std::string to_micros(const Json &ns)
{
    if (ns.is_null()) return "—";
    std::ostringstream text;
    text << std::fixed << std::setprecision(3) << ns.get<double>() / 1000.0;
    return text.str();
}

void html_start(std::ostream &out, const std::string &title)
{
    out << "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\">"
        << "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
        << "<title>" << escaped_html(title) << "</title><style>"
        << "body{max-width:64rem;margin:2rem auto;padding:0 1rem;color:#14253b;font:16px/1.5 system-ui}"
        << "table{width:100%;border-collapse:collapse;margin-bottom:1.5rem}"
        << "th,td{text-align:left;padding:.45rem .6rem;border-bottom:1px solid #c5d0dc}"
        << "th{background:#eff5fb}progress{width:min(100%,16rem);accent-color:#17619f}"
        << "code{overflow-wrap:anywhere}</style><body><h1>" << escaped_html(title) << "</h1>\n";
}

void html_row(std::ostream &out, const std::vector<std::string> &cells, const std::string &tag = "td")
{
    out << "<tr>";
    for (const auto &cell : cells)
        out << '<' << tag << '>' << escaped_html(cell) << "</" << tag << '>';
    out << "</tr>\n";
}

void bar_row(std::ostream &out, const std::string &label, std::size_t count, std::size_t total)
{
    out << "<tr><td>" << escaped_html(label) << "</td><td>" << count
        << "</td><td><progress aria-label=\"样本数 " << count
        << "\" value=\"" << count << "\" max=\"" << std::max<std::size_t>(total, 1)
        << "\"></progress></td></tr>\n";
}

void finish_file(std::ofstream &out, const fs::path &path)
{
    out.close();
    if (!out) throw std::runtime_error("Cannot write " + path.string());
}

struct ReportSample {
    int tid;
    std::size_t wake_line, run_line;
    Nanoseconds wake_ns, run_ns, delay_ns;
    int cpu;
};

void write_report(const fs::path &input, const fs::path &dir, const Json &summary,
                  const std::optional<ReportSample> &sample)
{
    const auto path = dir / "report.html";
    std::ofstream html(path);
    if (!html) throw std::runtime_error("Cannot open " + path.string());

    html_start(html, "SchedLens 调度延迟报告");
    const auto n = summary.at("n").get<std::size_t>();
    html << "<p>原始文件 <code>" << escaped_html(input.string()) << "</code></p>"
         << "<p><a href=\"samples.csv\">样本 CSV</a> · <a href=\"summary.json\">统计 JSON</a></p>"
         << "<p>样本数 " << n << " · 分析窗口 "
         << escaped_html(summary.at("scope").get<std::string>()) << "</p>\n";
    html << "<h2>延迟统计（µs）</h2><table>";
    html_row(html, {"P50", "P95", "P99"}, "th");
    html_row(html, {to_micros(summary.at("p50_ns")), to_micros(summary.at("p95_ns")),
                    to_micros(summary.at("p99_ns"))});
    html << "</table><h2>单条样本的时间线</h2>\n";

    if (sample) {
        using Event = std::tuple<Nanoseconds, std::size_t, std::string, std::string>;
        std::vector<Event> events = {
            {sample->wake_ns, sample->wake_line, "wake", "线程被唤醒"},
            {sample->run_ns, sample->run_line, "switch",
             sample->cpu >= 0 ? "切入 CPU " + std::to_string(sample->cpu) : "切入 CPU 未知"}
        };
        for (const auto &migration : summary.at("migrations")) {
            const auto ns = migration.at("ns").get<Nanoseconds>();
            if (migration.at("tid").get<int>() != sample->tid || ns < sample->wake_ns || ns > sample->run_ns)
                continue;
            events.emplace_back(ns, migration.at("line").get<std::size_t>(), "migrate",
                                "CPU " + migration.at("from_cpu").dump() + " → " + migration.at("to_cpu").dump());
        }
        std::sort(events.begin(), events.end());
        html << "<p>本轮最长有效样本 · TID " << sample->tid << " · "
             << to_micros(sample->delay_ns) << " µs</p><table>";
        html_row(html, {"事件", "原始行号", "自唤醒（µs）", "说明"}, "th");
        for (const auto &[ns, line, type, info] : events)
            html_row(html, {type, std::to_string(line), to_micros(ns - sample->wake_ns), info});
        html << "</table>\n";
    } else {
        html << "<p>没有有效配对。</p>\n";
    }

    html << "<h2>延迟分布</h2><table>";
    html_row(html, {"区间（µs）", "样本数", "占全部样本"}, "th");
    std::string lower = "0";
    bool first_bucket = true;
    for (const auto &bucket : summary.at("histogram")) {
        const auto &upper = bucket.at("upper_ns");
        const auto limit = to_micros(upper);
        const auto label = upper.is_null() ? "> " + lower
            : (first_bucket ? "[" : "(") + lower + ", " + limit + "]";
        bar_row(html, label, bucket.at("count").get<std::size_t>(), n);
        lower = limit;
        first_bucket = false;
    }

    html << "</table><h2>实际运行 CPU 分布</h2><table>";
    html_row(html, {"CPU", "样本数", "占全部样本"}, "th");
    std::size_t with_cpu = 0;
    for (const auto &[cpu, count] : summary.at("samples_by_run_cpu").items()) {
        const auto value = count.get<std::size_t>();
        bar_row(html, "CPU " + cpu, value, n);
        with_cpu += value;
    }
    if (with_cpu < n)
        bar_row(html, "CPU 未知", n - with_cpu, n);
    html << "</table></body></html>\n";
    finish_file(html, path);
}

Json read_json(const fs::path &path)
{
    std::ifstream input(path);
    if (!input) throw std::runtime_error("Cannot open " + path.string());
    return Json::parse(input);
}

std::string csv_field(const std::string &text)
{
    std::string quoted = "\"";
    for (char ch : text) {
        if (ch == '"') quoted += '"';
        quoted += ch;
    }
    return quoted + '"';
}

int compare_runs(const fs::path &root, const fs::path &out)
{
    std::vector<fs::path> runs;
    for (const auto &entry : fs::directory_iterator(root)) {
        if (!entry.is_directory())
            continue;
        const auto path = entry.path();
        if (fs::exists(path / "config.json") || fs::exists(path / "summary.json") ||
            fs::exists(path / "collector.log"))
            runs.push_back(path);
    }
    std::sort(runs.begin(), runs.end());
    if (runs.empty()) throw std::runtime_error("No run directories in " + root.string());

    fs::create_directories(out);
    const auto html_path = out / "comparison.html";
    const auto csv_path = out / "comparison.csv";
    std::ofstream html(html_path), csv(csv_path);
    if (!html || !csv) throw std::runtime_error("Cannot create comparison files");

    html_start(html, "SchedLens 多轮对比");
    html << "<p>延迟单位为 µs。— 表示字段缺失或没有有效数据。</p><table>";
    html_row(html, {"轮次", "条件", "实际 nice", "样本数", "P50", "P95", "P99", "丢失", "状态"}, "th");
    csv << "run,condition,actual_nice,n,p50_us,p95_us,p99_us,drops,status\n";

    for (const auto &run : runs) {
        std::vector<std::string> cells = {run.filename().string(), "—", "—", "—", "—", "—", "—", "—", "ok"};
        try {
            const auto cfg = run / "config.json";
            const auto raw_summary = run / "summary.json";
            if (fs::exists(cfg)) {
                const auto config = read_json(cfg);
                cells[1] = config.value("case", std::string{"—"});
                if (config.contains("actual_nice")) cells[2] = config.at("actual_nice").dump();
            } else {
                cells[8] = "missing_config";
            }

            if (fs::exists(raw_summary)) {
                const auto summary = read_json(raw_summary);
                cells[3] = summary.at("n").dump();
                cells[4] = to_micros(summary.at("p50_ns"));
                cells[5] = to_micros(summary.at("p95_ns"));
                cells[6] = to_micros(summary.at("p99_ns"));
                const auto &capture = summary.at("capture_stats");
                if (!capture.is_null()) cells[7] = capture.at("drops").dump();
                if (cells[8] == "ok") {
                    cells[8] = summary.value("status", std::string{"ok"});
                    if (!capture.is_null() && capture.at("drops").get<unsigned long long>() > 0)
                        cells[8] = "drops_reported";
                }
            } else {
                cells[8] = "missing_summary";
            }
        } catch (const std::exception &error) {
            std::cerr << run << ": " << error.what() << '\n';
            cells[8] = "invalid_data";
        }
        html_row(html, cells);
        for (std::size_t i = 0; i < cells.size(); ++i) {
            if (i) csv << ',';
            csv << csv_field(cells[i]);
        }
        csv << '\n';
    }
    html << "</table></body></html>\n";
    finish_file(csv, csv_path);
    finish_file(html, html_path);
    return 0;
}

int analyze(const fs::path &input, const fs::path &out, bool report)
{
    std::ifstream file(input);
    if (!file)
        throw std::runtime_error("Cannot open " + input.string());
    const Window window = read_window(input);

    std::filesystem::create_directories(out);
    std::ofstream csv(out / "samples.csv");
    if (!csv)
        throw std::runtime_error("Cannot write samples.csv");
    csv << "tid,wake_line,switch_line,wake_ns,run_ns,run_cpu,delay_ns\n";

    std::unordered_map<int, Wakeup> pending;
    std::vector<Nanoseconds> latencies;
    std::map<int, std::size_t> samples_by_cpu;
    Json migrations = Json::array();
    std::optional<ReportSample> longest;
    // Each sample is identified by its TID, two timestamps and run CPU.
    using SampleKey = std::tuple<int, Nanoseconds, Nanoseconds, int>;
    std::multiset<SampleKey> offline_samples, kernel_samples;
    std::optional<int> target;
    std::size_t line_no = 0;
    std::size_t duplicates = 0, no_wakeup = 0, reversed = 0;
    std::size_t pending_exits = 0, outside_window = 0;
    Json capture_stats = nullptr;

    for (std::string line; std::getline(file, line);) {
        ++line_no;
        try {
            const auto row = Json::parse(line);
            const auto type = row.at("type").get<std::string>();
            if (type == "ready") {
                target = row.at("tid").get<int>();
            } else if (type == "stats") {
                capture_stats = row;
            } else if (type == "migrate") {
                const auto tid = row.at("tid").get<int>();
                const auto ns = row.at("ns").get<Nanoseconds>();
                if (tid <= 0 || (target && tid != *target) || !window.contains(ns, ns))
                    continue;
                migrations.push_back({{"line", line_no}, {"tid", tid}, {"ns", ns},
                                      {"from_cpu", row.at("cpu").get<int>()},
                                      {"to_cpu", row.at("target").get<int>()}});
            } else if (type == "wake" || type == "wake_new" || type == "exit") {
                const auto tid = row.at("tid").get<int>();
                if (tid <= 0 || (target && tid != *target))
                    continue;
                if (type == "exit") {
                    pending_exits += pending.erase(tid);
                } else {
                    const auto ns = row.at("ns").get<Nanoseconds>();
                    const auto added = pending.emplace(tid, Wakeup{ns, line_no});
                    if (!added.second)
                        ++duplicates;
                }
            } else if (type == "switch") {
                const auto tid = row.at("next").get<int>();
                if (tid <= 0 || (target && tid != *target))
                    continue;
                const auto it = pending.find(tid);
                if (it == pending.end()) {
                    ++no_wakeup;
                    continue;
                }
                const Wakeup wake = it->second;
                pending.erase(it);
                const auto run = row.at("ns").get<Nanoseconds>();
                if (run < wake.ns) {
                    ++reversed;
                    continue;
                }
                if (!window.contains(wake.ns, run)) {
                    ++outside_window;
                    continue;
                }
                const auto cpu = row.value("cpu", -1);
                const auto delay = run - wake.ns;
                latencies.push_back(delay);
                if (report && (!longest || delay > longest->delay_ns))
                    longest = ReportSample{tid, wake.line, line_no, wake.ns, run, delay, cpu};
                if (cpu >= 0)
                    ++samples_by_cpu[cpu];
                offline_samples.emplace(tid, wake.ns, run, cpu);
                csv << tid << ',' << wake.line << ',' << line_no << ','
                    << wake.ns << ',' << run << ',';
                if (cpu >= 0)
                    csv << cpu;
                csv << ',' << delay << '\n';
            } else if (type == "sample") {
                const auto tid = row.at("tid").get<int>();
                const auto start = row.at("start_ns").get<Nanoseconds>();
                const auto run = row.at("ns").get<Nanoseconds>();
                if ((target && tid != *target) || !window.contains(start, run))
                    continue;
                kernel_samples.emplace(tid, start, run, row.value("cpu", -1));
            }
        } catch (const Json::exception &error) {
            throw std::runtime_error("Line " + std::to_string(line_no) + ": " + error.what());
        }
    }
    if (!file.eof())
        throw std::runtime_error("Error reading " + input.string());
    csv.close();
    if (!csv)
        throw std::runtime_error("Error writing samples.csv");

    auto summary = make_summary(latencies);
    summary["status"] = latencies.empty() ? "empty" : "ok";
    summary["scope"] = window.start ? "configured_window" : "entire_recording";
    summary["target_tid"] = target ? Json(*target) : Json(nullptr);
    summary["capture_stats"] = capture_stats;
    summary["samples_by_run_cpu"] = Json::object();
    for (const auto &[cpu, count] : samples_by_cpu)
        summary["samples_by_run_cpu"][std::to_string(cpu)] = count;
    summary["migration_count"] = migrations.size();
    summary["migrations"] = migrations;
    summary["diagnostics"] = {{"duplicates", duplicates}, {"switch_without_wake", no_wakeup},
                              {"reversed", reversed}, {"pending_exits", pending_exits},
                              {"pending_at_end", pending.size()}, {"outside_window", outside_window}};

    const auto kernel_count = kernel_samples.size();
    std::size_t matched = 0;
    for (const auto &sample : offline_samples) {
        const auto it = kernel_samples.find(sample);
        if (it != kernel_samples.end()) {
            kernel_samples.erase(it);
            ++matched;
        }
    }
    summary["kernel_comparison"] = {{"kernel_samples", kernel_count}, {"matched", matched},
                                     {"kernel_only", kernel_count - matched},
                                     {"offline_only", offline_samples.size() - matched}};

    std::ofstream json(out / "summary.json");
    json << summary.dump(2) << '\n';
    json.close();
    if (!json)
        throw std::runtime_error("Error writing summary.json");
    if (report)
        write_report(input, out, summary, longest);
    std::cout << "N=" << latencies.size() << '\n';
    return 0;
}

int main(int argc, char *argv[])
{
    const std::vector<long long> test_values = {10, 20, 30, 40, 100};
    assert(nearest_rank(test_values, 50) == 30);
    assert(nearest_rank(test_values, 95) == 100);
    assert(nearest_rank(test_values, 99) == 100);
    assert(!nearest_rank({}, 50).has_value());
    const std::string command = argc > 1 ? argv[1] : "";
    if (argc != 5 || std::string(argv[3]) != "--out" ||
        (command != "stats" && command != "report" && command != "compare")) {
        std::cerr << "Usage: schedlens-analyze (stats|report) INPUT --out DIR\n"
                  << "       schedlens-analyze compare STUDY_DIR --out DIR\n";
        return 1;
    }
    try {
        if (command == "compare")
            return compare_runs(argv[2], argv[4]);
        return analyze(argv[2], argv[4], command == "report");
    } catch (const std::exception &error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
