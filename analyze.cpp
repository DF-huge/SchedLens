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
    const auto rank = (percent * values.size() + 99) / 100;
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
        << "<title>" << escaped_html(title) << R"CSS(</title><style>
body{margin:0 auto;padding:2rem 5vw;max-width:62rem;background:#faf8f2;color:#24211d;
     font:16px/1.7 system-ui,"Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
h1{border-top:5px solid #b43120;padding-top:1rem;font-size:1.8rem;line-height:1.35}
h2{margin:2rem 0 .7rem;font-size:1.2rem}
table{width:100%;border-collapse:collapse;margin-bottom:1.5rem;border-block:1px solid #37332c}
th,td{text-align:left;padding:.5rem .65rem;border-bottom:1px solid #dad5c9;overflow-wrap:anywhere}
th{background:#ede8de;font-weight:600}tr:last-child td{border:0}
progress{width:min(100%,18rem);accent-color:#b43120}
code{color:#992c21;overflow-wrap:anywhere}
@media(max-width:650px){table{display:block;overflow:auto}th,td{white-space:nowrap;font-size:.84rem}}
@media print{body{background:white;padding:0}h2{break-after:avoid}tr{break-inside:avoid}}
</style><body><h1>)CSS" << escaped_html(title) << "</h1>\n";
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

// Revisit only the longest pair. Count switches on the destination CPU,
// without assuming the target spent its entire wait on that CPU.
Json explain_wait(const fs::path& input, const ReportSample& sample)
{
    Json answer = {{"wake_line", sample.wake_line}, {"run_line", sample.run_line},
                   {"cpu", sample.cpu}, {"tid", sample.tid}, {"prev", nullptr},
                   {"wake_ns", std::to_string(sample.wake_ns)}, {"run_ns", std::to_string(sample.run_ns)}};
    std::set<int> others;
    std::size_t changes = 0, idx = 0;
    auto& events = answer["events"] = Json::array();
    std::ifstream source(input);
    for (std::string line; std::getline(source, line);) {
        ++idx;
        auto row = Json::parse(line);
        if (idx == sample.run_line && row.contains("prev")) answer["prev"] = row["prev"];
        const bool endpoint = idx == sample.wake_line || idx == sample.run_line;
        if (endpoint || row.at("type") == "switch" || row.at("type") == "migrate") {
            const auto ns = row.at("ns").get<Nanoseconds>();
            const bool relevant = row.at("type") == "switch" ?
                sample.cpu >= 0 && row.value("cpu", -1) == sample.cpu :
                row.at("type") == "migrate" && row.value("tid", -1) == sample.tid;
            if (endpoint || (relevant && ns > sample.wake_ns && ns < sample.run_ns)) {
                if (!endpoint && events.size() >= 128) answer["truncated"] = true;
                else {
                    row["timestamp_ns"] = std::to_string(ns);
                    row["line"] = idx;
                    events.push_back(row);
                }
            }
        }
        if (sample.cpu < 0 || row.at("type") != "switch" || row.value("cpu", -1) != sample.cpu)
            continue;
        const auto ns = row.at("ns").get<Nanoseconds>();
        if (ns <= sample.wake_ns || ns >= sample.run_ns) continue;
        ++changes;
        int next = row.at("next").get<int>();
        if (next > 0 && next != sample.tid) others.insert(next);
    }
    answer["switches"] = changes;
    answer["other_tids"] = others;
    const auto path = input.parent_path() / "config.json";
    if (fs::exists(path)) {
        std::ifstream file(path);
        const auto cfg = Json::parse(file);
        for (const auto key : {"case", "actual_nice", "competitor_count", "actual_target_cpus", "sleep_ms"})
            if (cfg.contains(key)) answer[key] = cfg[key];
    }
    return answer;
}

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
    html << "</table><h2>性能分析</h2>";
    const auto& quality = summary.at("quality");
    html << "<p>质量核验　" << (quality.at("state") == "pass" ? "通过" :
        quality.at("state") == "offline" ? "离线样例" : "待复核");
    for (const auto& reason : quality.at("issues")) html << " · " << escaped_html(reason.get<std::string>());
    html << "</p>";
    if (summary.contains("thread_cpu_ns")) {
        html << "<h2>各线程实际使用的 CPU 时间</h2><p>按线程 CPU 时钟计量，包含本线程执行开销，睡眠不计。竞争者停止时间与目标窗口有少量边界差。</p><table>";
        html_row(html, {"线程","CPU 时间（µs）"}, "th");
        int i = 0;
        for (const auto& t : summary.at("thread_cpu_ns")) {
            html_row(html, {i ? "竞争者 " + std::to_string(i) : "目标", to_micros(t)});
            ++i;
        }
        html << "</table>";
    }
    if (summary.contains("affinity_steps"))
        html << "<p>主动改绑 " << summary.at("affinity_steps").size() << " 次，内核窗口内迁移 "
             << summary.at("migration_count") << " 次。两种计数独立核验。</p>";
    if (!summary.at("migrations").empty()) {
        html << "<h2>窗口内迁移</h2><table>";
        html_row(html, {"原始行","线程","源 CPU","目标 CPU","时间（ns）"}, "th");
        for (const auto& m : summary.at("migrations"))
            html_row(html, {m.at("line").dump(),m.at("tid").dump(),m.at("from_cpu").dump(),m.at("to_cpu").dump(),m.at("ns").dump()});
        html << "</table>";
    }
    if (sample) {
        const auto& a = summary.at("longest_wait");
        const auto& check = summary.at("kernel_comparison");
        const auto& stats = summary.at("capture_stats");
        html << "<p>按等待时间从短到长排列，P95 取第 " << (95 * n + 99) / 100
             << " 条。超过 1 毫秒的有 " << summary.at("histogram").back().at("count")
             << " 条，共 " << n << " 条。最长等待为 " << to_micros(sample->delay_ns) << " µs。</p>";
        if (a.contains("actual_nice") && a.contains("actual_target_cpus") && a.contains("competitor_count")) {
            html << "<p>目标可用 CPU " << escaped_html(a.at("actual_target_cpus").dump())
                 << "，实际 nice " << escaped_html(a.at("actual_nice").dump())
                 << "，额外竞争线程 " << escaped_html(a.at("competitor_count").dump()) << " 条。</p>";
            const auto mode = a.value("case", std::string{});
            if (mode == "migrate")
                html << "<p>可用 CPU 列初始掩码。主动改绑用于观察迁移，单独运行，不纳入五组对照。</p>";
            else if (mode == "wide")
                html << "<p>对比同核竞争组。放宽亲和性允许换核，请核对下方实际切入的 CPU 分布。</p>";
            else if (mode == "nice19" || mode == "nice10")
                html << "<p>与同核 nice 0 比较。目标 nice 增大时，在同组普通线程竞争下相对权重降低，可能更久才轮到它。重点比较 P99 和超过 1 毫秒的比例。</p>";
            else
                html << "<p>对比基线和同核竞争组。多个可运行线程共用一个逻辑 CPU 时需要轮流执行。比较 P50 与 P99，检查少数长等待是否被中位数掩盖。</p>";
        }
        if (sample->cpu >= 0) {
            html << "<p>最长等待期间，最终切入的 CPU " << sample->cpu << " 上记录到 "
                 << a.at("switches") << " 次中间切换，涉及 " << a.at("other_tids").size()
                 << " 个切入的其他非空闲线程。";
            if (a.at("prev").is_number_integer())
                html << "目标切入前的任务编号为 " << a.at("prev") << "（0 表示空闲）。";
            html << "一次切换只能说明当时谁在运行，不能据此认定整段等待的唯一原因。零次切换也可能是同一任务一直在执行。</p>";
        }
        if (stats.is_object() && stats.contains("drops")) {
            html << "<p>采集丢失 " << escaped_html(stats.at("drops").dump()) << " 条。内核与离线匹配 "
                 << check.at("matched") << " 组，仅内核 " << check.at("kernel_only")
                 << " 组，仅离线 " << check.at("offline_only") << " 组。";
            if (stats.at("drops") != 0 || check.at("kernel_only") != 0 || check.at("offline_only") != 0)
                html << "存在丢失或配对差异，先复查采集质量再比较性能。";
            html << "</p>";
        } else html << "<p>没有采集质量记录，无法核验丢失数。单条样本仅用于复算。</p>";
    }
    html << "<h2>从事件到结果</h2><p>源码处理路径（不代表内核调用栈）</p>"
         << "<p><code>on_wakeup</code> 按线程号保存首次唤醒时间 → <code>on_switch</code> 用 next 查找起点并删除 → "
         << "<code>emit</code> 写入环形缓冲区 → <code>on_event</code> 输出 JSONL → "
         << "<code>analyze</code> 独立配对 → <code>write_report</code> 生成报告。回放从 JSONL 开始。</p>"
         << "<h2>单条样本的时间线</h2>\n";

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
                    if (summary.contains("quality") && summary.at("quality").at("state") == "review") cells[8] = "review";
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
    std::vector<ReportSample> ranked;
    // Each sample is identified by its TID, two timestamps and run CPU.
    using SampleKey = std::tuple<int, Nanoseconds, Nanoseconds, int>;
    std::multiset<SampleKey> offline_samples, kernel_samples;
    std::optional<int> target;
    std::size_t raw_events = 0;
    Json mapping = nullptr;
    std::size_t line_no = 0;
    std::size_t duplicates = 0, no_wakeup = 0, reversed = 0;
    std::size_t pending_exits = 0, outside_window = 0;
    Json capture_stats = nullptr;

    for (std::string line; std::getline(file, line);) {
        ++line_no;
        try {
            const auto row = Json::parse(line);
            const auto type = row.at("type").get<std::string>();
            if (type != "ready" && type != "stats") ++raw_events;
            if (type == "ready") {
                mapping = row;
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
                if (report) {
                    ranked.push_back({tid, wake.line, line_no, wake.ns, run, delay, cpu});
                    if (!longest || delay > longest->delay_ns) longest = ranked.back();
                }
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

    summary["identity"] = mapping;
    summary["event_rows"] = raw_events;
    Json issues = Json::array();
    const auto config_path = input.parent_path() / "config.json";
    if (fs::exists(config_path)) {
        auto config = read_json(config_path);
        if (config.contains("target_tid") && (!mapping.is_object() ||
            mapping.value("local_tid", -1) != config.at("target_tid"))) issues.push_back("本地线程号不一致");
        if (config.contains("target_cpu_ns")) {
            Json times = Json::array({config.at("target_cpu_ns")});
            for (const auto& worker : config.at("competitors")) times.push_back(worker.at("cpu_ns"));
            summary["thread_cpu_ns"] = times;
        }
        if (config.contains("affinity_steps")) summary["affinity_steps"] = config.at("affinity_steps");
    }
    if (latencies.empty()) issues.push_back("无有效样本");
    if (reversed || !pending.empty()) issues.push_back("离线时间逆序或起点未闭合");
    if (capture_stats.is_object()) {
        const auto& a = capture_stats;
        if (!window.start) issues.push_back("缺少测量窗口");
        if (a.value("drops", -1LL) != 0) issues.push_back("有丢失或缺少丢失计数");
        if (a.value("received", -1LL) != static_cast<long long>(raw_events) ||
            a.value("attempts", -1LL) != static_cast<long long>(raw_events) + a.value("drops", 0LL))
            issues.push_back("发送、接收与事件行数不一致");
        if (a.value("insert_failures", -1) != 0 || a.value("reversed", -1) != 0)
            issues.push_back("内核配对异常或计数缺失");
        if (!a.value("target_exited", false)) issues.push_back("未确认目标退出");
        if (!target || !mapping.is_object() || a.value("kernel_tid",-1) != *target ||
            mapping.value("kernel_tid",-1) != *target) issues.push_back("内核线程号不一致");
        if (matched != kernel_count || matched != latencies.size()) issues.push_back("双路径配对不一致");
    } else if (window.start || (mapping.is_object() && mapping.value("source","") == "ebpf"))
        issues.push_back("缺少采集统计");
    summary["quality"] = {{"issues", issues}, {"state", !issues.empty() ? "review" :
        capture_stats.is_object() ? "pass" : "offline"}};
    if (longest) {
        summary["longest_wait"] = explain_wait(input, *longest);
        if (window.start) {
            summary["window_start_ns"] = std::to_string(*window.start);
            summary["window_end_ns"] = std::to_string(*window.end);
        }
        // Link each rank to an actual in-window pair. Break equal delays by input order.
        std::stable_sort(ranked.begin(), ranked.end(), [](const auto& a, const auto& b) {
            return a.delay_ns < b.delay_ns;
        });
        for (int percent : {50, 95, 99, 100}) {
            const auto rank = (ranked.size() * percent + 99) / 100;
            const auto& r = percent == 100 ? *longest : ranked.at(rank - 1);
            summary["landmarks"].push_back({{"percent", percent}, {"rank", rank},
                {"wake_line", r.wake_line}, {"run_line", r.run_line}, {"cpu", r.cpu}, {"tid", r.tid},
                {"wake_ns", std::to_string(r.wake_ns)}, {"run_ns", std::to_string(r.run_ns)}});
        }
    }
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
