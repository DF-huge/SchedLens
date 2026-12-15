#pragma once
#include <algorithm>
#include <array>
#include <deque>
#include <stdexcept>
#include <string>
#include <vector>

// 课堂模型：一颗 CPU，三个任务，时间从 0 开始，切换不耗时。
namespace lesson {
struct Task {
    int arrival;   // 何时进入就绪队列
    int burst;     // 一共需要多少格 CPU 时间
    int priority;  // 只在优先级算法中使用，1 最高，9 最低
};

struct Frame {
    int running; // 0、1、2 代表 A、B、C，-1 表示空闲
    std::deque<int> waiting;
    std::array<int, 3> remaining;
    std::string reason;
};

struct Result {
    std::vector<Frame> frames;
    std::array<int, 3> first{-1, -1, -1}, finish{};
};

inline Result simulate(const std::array<Task, 3>& tasks, const std::string& mode, int quantum)
{
    if (mode != "fcfs" && mode != "rr" && mode != "priority" && mode != "preempt")
        throw std::invalid_argument("未知的调度算法");
    if (quantum < 1 || quantum > 6) throw std::invalid_argument("时间片范围为 1 到 6");
    Result result;
    std::array<int, 3> left{};
    for (int i = 0; i < 3; ++i) {
        const auto& t = tasks[i];
        if (t.arrival < 0 || t.arrival > 12 || t.burst < 1 || t.burst > 12 ||
            t.priority < 1 || t.priority > 9)
            throw std::invalid_argument("请检查到达时间、运行时间和优先级的范围");
        left[i] = t.burst;
    }

    // 同级先看谁先到，同时到达按 A、B、C 的顺序。
    auto higher = [&](int a, int b) {
        if (tasks[a].priority != tasks[b].priority) return tasks[a].priority < tasks[b].priority;
        if (tasks[a].arrival != tasks[b].arrival) return tasks[a].arrival < tasks[b].arrival;
        return a < b;
    };
    std::deque<int> ready;
    int running = -1, used = 0, finished = 0;
    for (int now = 0; finished < 3; ++now) {
        // 时间片边界：新到达的任务先入队，刚用完时间片的任务随后排到队尾。
        for (int i = 0; i < 3; ++i)
            if (tasks[i].arrival == now) ready.push_back(i);
        std::string reason;
        if (mode == "rr" && running >= 0 && used == quantum) {
            ready.push_back(running);
            running = -1;
            reason = "时间片用完，原任务排到队尾。";
        }
        if (mode == "priority" || mode == "preempt") {
            // 只有抢占式允许更高优先级的任务中断正在运行的任务。
            if (mode == "preempt" && running >= 0 && !ready.empty()) {
                int best = *std::min_element(ready.begin(), ready.end(), higher);
                if (tasks[best].priority < tasks[running].priority) {
                    reason = "更高优先级的任务到达，暂停原任务。";
                    ready.push_back(running);
                    running = -1;
                }
            }
            std::sort(ready.begin(), ready.end(), higher);
        }
        if (running < 0 && !ready.empty()) {
            running = ready.front();
            ready.pop_front();
            used = 0;
            reason += (mode == "fcfs" || mode == "rr") ? "取出队首任务。" : "选择就绪任务中优先级最高的一个。";
        } else if (running < 0) {
            reason = "没有任务就绪，CPU 空闲。";
        } else if (mode == "rr") {
            reason = "时间片还剩 " + std::to_string(quantum - used) + " 格，继续执行。";
        } else {
            reason = mode == "preempt" ? "没有更高优先级的任务，继续执行。" : "当前任务尚未完成，不能中途换人。";
        }
        // 执行 [now, now + 1) 这一格，记录格末的剩余时间。
        if (running >= 0) {
            if (result.first[running] < 0) result.first[running] = now;
            --left[running];
            ++used;
            if (left[running] == 0) {
                result.finish[running] = now + 1;
                ++finished;
                reason += "本格结束时完成。";
            }
        }
        result.frames.push_back({running, ready, left, reason});
        if (running >= 0 && left[running] == 0) running = -1;
    }
    return result;
}
} // namespace lesson
