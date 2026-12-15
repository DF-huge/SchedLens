#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <map>
#include <optional>
#include <regex>
#include <stdexcept>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

namespace fs = std::filesystem;
using Json = nlohmann::json;

const std::vector<std::string> conditions = {"baseline", "load", "wide", "nice10", "nice19"};
const std::regex study_name(R"((?:r|extra)[1-9][0-9]*-(baseline|load|wide|nice10|nice19))");
const std::regex overhead_name(R"((off|on)-[0-9]+)");

Json read_json(const fs::path& path)
{
    std::ifstream input(path);
    if (!input) throw std::runtime_error("Cannot read " + path.string());
    return Json::parse(input);
}

std::ofstream open_table(const fs::path& path)
{
    std::ofstream output(path);
    output.exceptions(std::ios::failbit | std::ios::badbit);
    return output;
}

struct Quality {
    std::string decision;
    std::optional<long long> p95;
};

Quality check_quality(const Json& config, const Json& summary, const std::string& condition)
{
    if (config.at("case") != condition ||
        config.at("window_end_ns").get<long long>() <= config.at("window_start_ns").get<long long>())
        return {"invalid_config", std::nullopt};
    if (summary.at("scope") != "configured_window")
        return {"invalid_window", std::nullopt};

    const auto count = summary.at("n").get<long long>();
    const auto& p95_field = summary.at("p95_ns");
    if (count <= 0 || p95_field.is_null()) return {"no_samples", std::nullopt};
    if (!p95_field.is_number_integer())
        return {"missing_or_invalid_data", std::nullopt};

    const auto p95 = p95_field.get<long long>();
    if (p95 < 0) return {"missing_or_invalid_data", std::nullopt};
    if (summary.at("capture_stats").at("drops") != 0) return {"drops", p95};

    const auto& stats = summary.at("capture_stats");
    if (!stats.at("target_exited").get<bool>() || stats.at("attempts") != stats.at("received") ||
        stats.at("insert_failures") != 0 || stats.at("reversed") != 0)
        return {"incomplete_capture", p95};
    if (summary.contains("quality") && summary.at("quality").at("state") != "pass")
        return {"review", p95};
    const auto& paired = summary.at("kernel_comparison");
    if (paired.at("matched") != count || paired.at("kernel_only") != 0 ||
        paired.at("offline_only") != 0)
        return {"pair_mismatch", p95};
    return {"include", p95};
}

void write_stats(std::ostream& output, const std::string& name, std::vector<double> values)
{
    output << name << ',' << values.size();
    if (values.empty()) {
        output << ",,,\n";
        return;
    }
    std::sort(values.begin(), values.end());
    const auto middle = values.size() / 2;
    double median = values[middle];
    if (values.size() % 2 == 0)
        median = values[middle - 1] / 2.0 + values[middle] / 2.0;
    output << ',' << std::setprecision(15) << median << ','
           << values.front() << ',' << values.back() << '\n';
}

void summarize_study(const fs::path& root)
{
    std::ifstream status(root / "status.tsv");
    if (!status) throw std::runtime_error("Cannot read status.tsv");
    std::map<std::string, std::string> commands;
    std::string line;
    if (!std::getline(status, line) || line != "run\tcondition\tcommand_status")
        throw std::runtime_error("Invalid status.tsv header");

    // Keep failed rounds even if they left no directory.
    while (std::getline(status, line)) {
        const auto first = line.find('\t');
        const auto second = line.rfind('\t');
        if (first == second)
            throw std::runtime_error("Invalid status.tsv row");
        commands[line.substr(0, first)] = line.substr(second + 1);
    }
    // A fresh extraN-... folder is a supplemental run.
    for (const auto& entry : fs::directory_iterator(root)) {
        if (!entry.is_directory()) continue;
        const auto name = entry.path().filename().string();
        if (std::regex_match(name, study_name))
            commands.try_emplace(name, name.rfind("extra", 0) == 0 ? "supplement" : "unrecorded");
    }

    auto quality = open_table(root / "quality.tsv");
    quality << "run\tcondition\tcommand_status\tdecision\tp95_ns\n";
    std::map<std::string, std::vector<double>> values;

    for (const auto& [name, command] : commands) {
        std::smatch match;
        if (!std::regex_match(name, match, study_name)) continue;
        const std::string condition = match[1];
        Quality result{"command_failed", std::nullopt};
        if (command == "ok" || command == "supplement") {
            try {
                const auto folder = root / name;
                result = check_quality(read_json(folder / "config.json"),
                                       read_json(folder / "summary.json"), condition);
            } catch (const std::exception& error) {
                result.decision = "missing_or_invalid_data";
                std::cerr << name << ": " << error.what() << '\n';
            }
        }
        if (result.decision == "include")
            values[condition].push_back(static_cast<double>(*result.p95));
        quality << name << '\t' << condition << '\t' << command << '\t' << result.decision << '\t';
        if (result.p95) quality << *result.p95;
        quality << '\n';
    }

    auto summary = open_table(root / "study-summary.csv");
    summary << "condition,included,median_p95_ns,min_p95_ns,max_p95_ns\n";
    for (const auto& condition : conditions)
        write_stats(summary, condition, values[condition]);
    quality.close();
    summary.close();
    std::cout << (root / "study-summary.csv").string() << '\n';
}

void summarize_overhead(const fs::path& root)
{
    std::vector<fs::path> folders;
    for (const auto& entry : fs::directory_iterator(root)) {
        if (entry.is_directory()) folders.push_back(entry.path());
    }
    std::sort(folders.begin(), folders.end());

    auto details = open_table(root / "overhead.csv");
    details << "run,collector,work_units,wall_seconds,units_per_second,decision\n";
    std::map<std::string, std::vector<double>> values;
    std::optional<Json> reference;
    for (const auto& folder : folders) {
        const auto name = folder.filename().string();
        std::smatch match;
        if (!std::regex_match(name, match, overhead_name)) continue;
        const std::string mode = match[1];
        long long work = 0;
        double seconds = 0, rate = 0;
        std::string decision = "include";

        try {
            const auto config = read_json(folder / "config.json");
            std::ifstream flag(folder / "mode.txt");
            std::string actual_mode;
            if (!(flag >> actual_mode) || actual_mode != mode || config.at("case") != "baseline")
                throw std::runtime_error("unexpected mode or case");
            const Json settings = Json::array({
                config.at("case"), config.at("actual_target_cpus").get<std::vector<int>>(),
                config.at("actual_nice"), config.at("sleep_ms"), config.at("seconds"),
                config.at("competitor_count")
            });
            work = config.at("work_units").get<long long>();
            seconds = config.at("wall_seconds").get<double>();
            if (!std::isfinite(seconds) || seconds <= 0 || work < 0)
                throw std::runtime_error("invalid workload result");
            rate = static_cast<double>(work) / seconds;
            if (!std::isfinite(rate))
                throw std::runtime_error("invalid throughput");
            if (mode == "on" &&
                check_quality(config, read_json(folder / "summary.json"), "baseline").decision != "include")
                throw std::runtime_error("capture quality");
            if (reference && settings != *reference)
                throw std::runtime_error("settings differ");
            reference = settings;
        } catch (const std::exception& error) {
            decision = "exclude";
            std::cerr << name << ": " << error.what() << '\n';
        }

        details << name << ',' << mode << ',';
        if (decision == "include") {
            values[mode].push_back(rate);
            details << work << ',' << std::defaultfloat << std::setprecision(15) << seconds
                    << ',' << std::fixed << std::setprecision(3) << rate;
        } else {
            details << ",,";
        }
        details << ',' << decision << '\n';
    }

    auto summary = open_table(root / "overhead-summary.csv");
    summary << "collector,included,median_units_per_second,min_units_per_second,max_units_per_second\n";
    for (const std::string mode : {"off", "on"})
        write_stats(summary, mode, values[mode]);
    details.close();
    summary.close();
    std::cout << (root / "overhead-summary.csv").string() << '\n';
}

long long seconds_to_ns(const std::string& text)
{
    const std::regex decimal(R"(([0-9]{1,9})(?:\.([0-9]{1,9}))?)");
    std::smatch match;
    if (!std::regex_match(text, match, decimal))
        throw std::runtime_error("Use nonnegative trace seconds with up to 9 decimal places");
    std::string fraction = match[2];
    fraction.resize(9, '0');
    return std::stoll(match[1].str()) * 1'000'000'000LL + std::stoll(fraction);
}

int main(int argc, char* argv[])
{
    const std::string mode = argc > 1 ? argv[1] : "";
    const bool summary_mode = mode == "study" || mode == "overhead";
    if ((mode == "--help" && argc == 2) ||
        (!(summary_mode && argc == 3) && !(mode == "trace" && argc == 5))) {
        std::cout << "Usage: study-summary study|overhead RUN_ROOT\n"
                  << "       study-summary trace WAKE_SECONDS RUN_SECONDS SCHEDLENS_NS\n";
        return mode == "--help" && argc == 2 ? 0 : 2;
    }

    try {
        if (mode == "study") summarize_study(argv[2]);
        else if (mode == "overhead") summarize_overhead(argv[2]);
        else {
            const auto trace_ns = seconds_to_ns(argv[3]) - seconds_to_ns(argv[2]);
            const std::string measured = argv[4];
            if (!std::regex_match(measured, std::regex("[0-9]+")))
                throw std::runtime_error("SCHEDLENS_NS must be a nonnegative integer");
            const auto schedlens_ns = std::stoll(measured);
            if (trace_ns < 0) throw std::runtime_error("Switch time is before wake time");
            std::cout << "trace-cmd delay: " << trace_ns << " ns\n"
                      << "SchedLens delay: " << schedlens_ns << " ns\n"
                      << "trace-cmd - SchedLens: " << trace_ns - schedlens_ns << " ns\n";
        }
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
