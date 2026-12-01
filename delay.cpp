#include <optional>
#include <nlohmann/json.hpp>
#include <fstream>
#include <iostream>
#include <string>

int main(int argc, char* argv[])
{
    if (argc != 2) {
        std::cerr << "Usage: ./build/delay <file>\n";
        return 1;
    }

    std::ifstream file(argv[1]);
    if (!file) {
        std::cerr << "Cannot open " << argv[1] << '\n';
        return 1;
    }
    std::string line;
    std::optional<long long> wakeup;
    while (std::getline(file, line)) {
auto row = nlohmann::json::parse(line);
const std::string type = row.at("type").get<std::string>();

if (type == "wake" && row.at("tid").get<int>() == 1001) {
    std::cout << row.at("ns").get<long long>() << '\n';
}
        }
    }
    return 0;
}
