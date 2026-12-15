#include <bpf/libbpf.h>
#include <sys/stat.h>

#include <cerrno>
#include <charconv>
#include <chrono>
#include <csignal>
#include <cstdio>
#include <cstring>
#include <iostream>
#include <memory>
#include <string>
#include <thread>

#include "event.h"
#include "sched.skel.h"

struct Options {
    unsigned int tid = 0;
    unsigned int seconds = 12;
};

static unsigned long long received = 0;
static volatile std::sig_atomic_t stopping = 0;

static void handle_stop(int)
{
    stopping = 1;
}

static void print_usage(std::ostream &out)
{
    out << "Usage: ./build/schedlens [--tid TID] [--seconds N]\n";
}

static bool parse_options(int argc, char *argv[], Options &options)
{
    for (int i = 1; i < argc; ++i) {
        const std::string flag = argv[i];
        if ((flag != "--tid" && flag != "--seconds") || i + 1 >= argc)
            return false;

        const char *start = argv[++i];
        const char *end = start + std::strlen(start);
        unsigned int value = 0;
        const auto result = std::from_chars(start, end, value);
        if (result.ec != std::errc{} || result.ptr != end || value == 0)
            return false;

        if (flag == "--tid")
            options.tid = value;
        else
            options.seconds = value;
    }
    return true;
}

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
    } else if (row.type == MIGRATE) {
        std::cout << "{\"type\":\"migrate\",\"tid\":" << row.tid
                  << ",\"target\":" << row.target;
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

int main(int argc, char *argv[])
{
    if (argc == 2 && std::string(argv[1]) == "--help") {
        print_usage(std::cout);
        return 0;
    }

    Options options;
    if (!parse_options(argc, argv, options)) {
        print_usage(std::cerr);
        return 2;
    }

    if (std::signal(SIGINT, handle_stop) == SIG_ERR ||
        std::signal(SIGTERM, handle_stop) == SIG_ERR) {
        std::cerr << "Cannot set signal handlers\n";
        return 1;
    }

    std::unique_ptr<sched_bpf, decltype(&sched_bpf__destroy)> obj(
        sched_bpf__open(), sched_bpf__destroy);
    if (!obj) {
        std::cerr << "open failed\n";
        return 1;
    }

    if (options.tid != 0) {
        const std::string path = "/proc/" + std::to_string(options.tid) + "/ns/pid";
        struct stat pid_namespace{};
        if (stat(path.c_str(), &pid_namespace) != 0) {
            std::perror("Cannot read the target PID namespace");
            return 1;
        }

        obj->rodata->local_tid = options.tid;
        obj->rodata->pidns_device = pid_namespace.st_dev;
        obj->rodata->pidns_inode = pid_namespace.st_ino;
    }

    if (sched_bpf__load(obj.get()) != 0) {
        std::cerr << "load failed\n";
        return 1;
    }

    std::unique_ptr<ring_buffer, decltype(&ring_buffer__free)> queue(
        ring_buffer__new(bpf_map__fd(obj->maps.events), on_event, nullptr, nullptr),
        ring_buffer__free);
    if (!queue || sched_bpf__attach(obj.get()) != 0) {
        std::cerr << "ring buffer setup or attach failed\n";
        return 1;
    }
    std::cerr << "attached\n";

    const volatile auto *mapped_tid = &obj->bss->kernel_tid;
    unsigned int kernel_tid = 0;
    auto ready_to_read = [&]() {
        if (options.tid == 0 || kernel_tid != 0)
            return true;

        kernel_tid = *mapped_tid;
        if (kernel_tid == 0)
            return false;

        std::cout << "{\"type\":\"ready\",\"source\":\"ebpf\",\"local_tid\":"
                  << options.tid << ",\"kernel_tid\":" << kernel_tid
                  << ",\"tid\":" << kernel_tid << "}\n";
        return true;
    };

    using Clock = std::chrono::steady_clock;
    const auto deadline = Clock::now() + std::chrono::seconds(options.seconds);
    while (!stopping && Clock::now() < deadline) {
        if (ready_to_read() && ring_buffer__consume(queue.get()) < 0) {
            std::cerr << "ring buffer read failed\n";
            return 1;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }

    sched_bpf__detach(obj.get());
    if (stopping) {
        std::cerr << "Capture interrupted\n";
        return 1;
    }
    if (!ready_to_read()) {
        std::cerr << "No PID namespace mapping. Press Enter in the target after attached.\n";
        return 1;
    }
    if (ring_buffer__consume(queue.get()) < 0) {
        std::cerr << "ring buffer final read failed\n";
        return 1;
    }

    const auto &counts = *obj->bss;
    std::cerr << "attempted=" << counts.attempted << " dropped=" << counts.dropped
              << " received=" << received << " duplicates=" << counts.duplicates
              << " insert_failures=" << counts.insert_failures << " reversed=" << counts.reversed
              << " pending_exits=" << counts.pending_exits << '\n';

    if (options.tid != 0) {
        std::cout << "{\"type\":\"stats\",\"kernel_tid\":" << kernel_tid
                  << ",\"attempts\":" << counts.attempted
                  << ",\"drops\":" << counts.dropped
                  << ",\"received\":" << received
                  << ",\"duplicates\":" << counts.duplicates
                  << ",\"insert_failures\":" << counts.insert_failures
                  << ",\"reversed\":" << counts.reversed
                  << ",\"pending_exits\":" << counts.pending_exits
                  << ",\"target_exited\":" << (counts.target_exited ? "true" : "false")
                  << "}\n";
    }

    std::cout.flush();
    if (!std::cout) {
        std::cerr << "Output write failed\n";
        return 1;
    }
    return 0;
}
