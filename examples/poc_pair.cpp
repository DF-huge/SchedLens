#include <nlohmann/json.hpp>
#include <fstream>
#include <iostream>
#include <string>
#include <unordered_map>

struct Start {
    unsigned long long ns;
    std::size_t line;
};

int main(int argc, char *argv[])
{
    if (argc != 2) {
        std::cerr << "Usage: ./build/poc-pair FILE\n";
        return 1;
    }

    std::ifstream file(argv[1]);
    if (!file) {
        std::cerr << "Cannot open " << argv[1] << '\n';
        return 1;
    }

    std::unordered_map<unsigned int, Start> pending;
    std::size_t line_no = 0;
    for (std::string line; std::getline(file, line);) {
        ++line_no;
        try {
            const auto row = nlohmann::json::parse(line);
            const auto type = row.at("type").get<std::string>();
            if (type == "wake") {
                const auto tid = row.at("tid").get<unsigned int>();
                const auto ns = row.at("ns").get<unsigned long long>();
                pending.emplace(tid, Start{ns, line_no});
            } else if (type == "switch") {
                const auto tid = row.at("next").get<unsigned int>();
                const auto ns = row.at("ns").get<unsigned long long>();
                const auto it = pending.find(tid);
                if (it == pending.end() || ns < it->second.ns)
                    continue;

                std::cout << "tid=" << tid << " wake_line=" << it->second.line
                          << " switch_line=" << line_no << " delay_us="
                          << (ns - it->second.ns) / 1000.0 << '\n';
                pending.erase(it);
            }
        } catch (const nlohmann::json::exception &error) {
            std::cerr << "line " << line_no << ": " << error.what() << '\n';
            return 1;
        }
    }
    return file.eof() && std::cout ? 0 : 1;
}
