#include <bpf/libbpf.h>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <iostream>
#include <thread>

#include "event.h"
#include "sched.skel.h"

static unsigned long long received = 0;

int on_event(void *, void *data, std::size_t size)
{
    if (size != sizeof(event))
        return -EINVAL;

    event row{};
    std::memcpy(&row, data, sizeof(row));

    if (row.type == WAKE) {
        std::cout << "{\"type\":\"wake\",\"tid\":" << row.tid
                  << ",\"target\":" << row.target;
    } else if (row.type == SWITCH) {
        std::cout << "{\"type\":\"switch\",\"next\":" << row.next
                  << ",\"prev\":" << row.prev;
    } else if (row.type == EXIT_TASK) {
        std::cout << "{\"type\":\"exit\",\"tid\":" << row.tid;
    } else if (row.type == SAMPLE) {
        std::cout << "{\"type\":\"sample\",\"tid\":" << row.tid
                  << ",\"start_ns\":" << row.start_ns;
    } else {
        return -EINVAL;
    }

    std::cout << ",\"ns\":" << row.ns
              << ",\"cpu\":" << row.cpu << "}\n";
    if (!std::cout)
        return -EIO;

    ++received;
    return 0;
}

int main()
{
    using Clock = std::chrono::steady_clock;

    auto *obj = sched_bpf__open_and_load();
    if (!obj) {
        std::cerr << "open/load failed\n";
        return 1;
    }

    auto *queue = ring_buffer__new(
        bpf_map__fd(obj->maps.events), on_event, nullptr, nullptr);
    if (!queue) {
        std::cerr << "ring_buffer__new failed\n";
        sched_bpf__destroy(obj);
        return 1;
    }

    int rc = sched_bpf__attach(obj);
    if (rc == 0) {
        std::cerr << "attached\n";

        const auto end = Clock::now() + std::chrono::seconds(12);
        while (Clock::now() < end) {
            std::this_thread::sleep_for(std::chrono::milliseconds(20));
            rc = ring_buffer__consume(queue);
            if (rc < 0)
                break;
            rc = 0;
        }

        sched_bpf__detach(obj);
        if (rc == 0)
            rc = ring_buffer__consume(queue);
    }

    if (rc < 0)
        std::cerr << "attach/read failed: " << rc << '\n';

    std::cerr << "attempted=" << obj->bss->attempted
              << " dropped=" << obj->bss->dropped
              << " received=" << received
              << " duplicates=" << obj->bss->duplicates
              << " insert_failures=" << obj->bss->insert_failures
              << " reversed=" << obj->bss->reversed
              << " pending_exits=" << obj->bss->pending_exits << '\n';

    ring_buffer__free(queue);
    sched_bpf__destroy(obj);
    return rc < 0 ? 1 : 0;
}
