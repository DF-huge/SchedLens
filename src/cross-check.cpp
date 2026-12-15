// Match trace-cmd report -t events to a SchedLens analysis of the same run.
// The optional leading "line|" preserves source lines in a filtered classroom trace.
#include <nlohmann/json.hpp>
#include <algorithm>
#include <fstream>
#include <iostream>
#include <map>
#include <regex>
#include <set>
#include <sstream>
#include <stdexcept>
#include <vector>

using Ns = long long;
struct Edge { Ns time; int cpu, line; };
struct Pair { int tid; Edge wake, run; };

std::vector<Pair> read_trace(std::istream& in, int tid)
{
    const std::regex format(R"(\[([0-9]+)\]\s+([0-9]+)\.([0-9]{1,9}):\s+sched_(wakeup|switch):)");
    const std::regex field(R"(\s(pid|next_pid)=([0-9]+)(\s|$))");
    std::vector<Pair> pairs;
    Edge start{};
    int number = 0;
    for (std::string line; std::getline(in, line);) {
        ++number;
        std::smatch match, id;
        if (!std::regex_search(line, match, format) || !std::regex_search(line, id, field)
            || std::stoi(id[2]) != tid) continue;
        const bool wake = match[4] == "wakeup";
        if (wake != (id[1] == "pid")) continue;
        auto fraction = match[3].str();
        fraction.resize(9, '0');
        const auto bar = line.find('|');
        const auto line_no = bar != std::string::npos && bar > 0 &&
            line.find_first_not_of("0123456789") == bar ? std::stoi(line.substr(0,bar)) : number;
        Edge edge{std::stoll(match[2]) * 1000000000LL + std::stoll(fraction),
                  std::stoi(match[1]), line_no};
        if (wake) {
            if (!start.line) start = edge;
        } else if (start.line) {
            if (edge.time >= start.time) pairs.push_back({tid,start,edge});
            start = {};
        }
    }
    return pairs;
}

int main(int argc, char** argv) try {
    if (argc != 4) throw std::runtime_error("Usage: cross-check events.jsonl samples.csv trace.txt > aligned.csv");
    std::ifstream events(argv[1]), samples(argv[2]), trace(argv[3]);
    if (!events || !samples || !trace) throw std::runtime_error("Cannot open input");
    std::map<int, Edge> points;
    int tid = 0, line_no = 0;
    for (std::string line; std::getline(events, line);) {
        ++line_no;
        const auto e = nlohmann::json::parse(line);
        if (e.at("type") == "ready") tid = e.at("tid");
        if ((e.at("type") == "wake" && e.at("tid") == tid) ||
            (e.at("type") == "switch" && e.at("next") == tid))
            points[line_no] = {e.at("ns"),e.at("cpu"),line_no};
    }
    if (tid <= 0) throw std::runtime_error("Missing target TID");
    const auto other = read_trace(trace,tid);
    std::vector<Pair> local;
    std::string line;
    std::getline(samples,line);
    while (std::getline(samples,line)) {
        std::replace(line.begin(), line.end(), ',', ' ');
        std::istringstream input(line);
        int target, first, last, cpu;
        Ns start, end, delay;
        if (!(input >> target >> first >> last >> start >> end >> cpu >> delay) ||
            target != tid || first >= last || start != points.at(first).time ||
            end != points.at(last).time || cpu != points.at(last).cpu || delay != end - start)
            throw std::runtime_error("Sample and raw lines disagree");
        local.push_back({tid,points.at(first),points.at(last)});
    }
    std::vector<std::vector<std::size_t>> candidates(local.size());
    std::vector<int> used(other.size());
    for (std::size_t i = 0; i < local.size(); ++i)
        for (std::size_t j = 0; j < other.size(); ++j) {
            const auto &a = local[i], &b = other[j];
            if (a.wake.cpu != b.wake.cpu || a.run.cpu != b.run.cpu ||
                std::abs(a.wake.time-b.wake.time) > 100000 || std::abs(a.run.time-b.run.time) > 100000) continue;
            candidates[i].push_back(j);
            ++used[j];
        }
    std::cout << "tid,wake_cpu,run_cpu,sl_wake_ns,sl_run_ns,trace_wake_ns,trace_run_ns,sl_wake_line,sl_switch_line,trace_wake_line,trace_switch_line,schedlens_ns,trace_ns,abs_diff_ns,max_offset_ns\n";
    std::vector<Ns> errors;
    for (std::size_t i = 0; i < local.size(); ++i) {
        if (candidates[i].size() != 1 || used[candidates[i][0]] != 1) continue;
        const auto& a = local[i];
        const auto& b = other[candidates[i][0]];
        const auto sl = a.run.time-a.wake.time, tr = b.run.time-b.wake.time;
        errors.push_back(std::abs(sl-tr));
        std::cout << tid << ',' << a.wake.cpu << ',' << a.run.cpu << ',' << a.wake.time << ',' << a.run.time
                  << ',' << b.wake.time << ',' << b.run.time << ',' << a.wake.line << ',' << a.run.line
                  << ',' << b.wake.line << ',' << b.run.line << ',' << sl << ',' << tr << ',' << errors.back()
                  << ',' << std::max(std::abs(a.wake.time-b.wake.time), std::abs(a.run.time-b.run.time)) << '\n';
    }
    std::sort(errors.begin(),errors.end());
    const auto n = errors.size();
    std::cerr << "matched=" << n << "/" << local.size();
    if (n) std::cerr << " median_abs_ns=" << (errors[(n-1)/2]+errors[n/2])/2.0
                     << " p95_abs_ns=" << errors[(95*n+99)/100-1] << " max_abs_ns=" << errors.back();
    std::cerr << '\n';
    return n && n == local.size() ? 0 : 2;
} catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
}
