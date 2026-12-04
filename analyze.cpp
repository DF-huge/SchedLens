#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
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

int analyze(const std::filesystem::path &input, const std::filesystem::path &out)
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
    if (argc != 5 || std::string(argv[1]) != "stats" || std::string(argv[3]) != "--out") {
        std::cerr << "Usage: schedlens-analyze stats INPUT --out DIR\n";
        return 1;
    }
    try {
        return analyze(argv[2], argv[4]);
    } catch (const std::exception &error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
