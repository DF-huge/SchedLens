#include "scheduler.hpp"
#include <cassert>
#include <iostream>

int main()
{
    using namespace lesson;
    const std::array<Task, 3> tasks{{{0, 5, 3}, {1, 2, 1}, {2, 1, 2}}};
    auto order = [](const Result& result) {
        std::string trace;
        for (const auto& frame : result.frames)
            trace += frame.running < 0 ? '-' : 'A' + frame.running;
        return trace;
    };
    assert(order(simulate(tasks, "fcfs", 2)) == "AAAAABBC");
    assert(order(simulate(tasks, "rr", 2)) == "AABBCAAA");
    assert(order(simulate(tasks, "priority", 2)) == "AAAAABBC");
    auto p = simulate(tasks, "preempt", 2);
    assert(order(p) == "ABBCAAAA");
    assert(p.first[1] == 1 && p.finish[0] == 8 && p.frames[1].waiting.front() == 0);
    const std::array<Task, 3> ties{{{2, 2, 1}, {2, 1, 1}, {3, 1, 1}}};
    assert(order(simulate(ties, "preempt", 1)) == "--AABC");
    assert(order(simulate(ties, "rr", 1)) == "--ABCA");
    assert(order(simulate({{{0, 1, 3}, {0, 2, 2}, {0, 1, 1}}}, "priority", 2)) == "CBBA");
    for (auto mode : {"rr", "invalid"}) {
        bool rejected = false;
        try { simulate(tasks, mode, std::string(mode) == "rr" ? 0 : 1); }
        catch (const std::invalid_argument&) { rejected = true; }
        assert(rejected);
    }
    std::cout << "Scheduler tests passed\n";
}
