#pragma once

enum event_type { WAKE = 1, SWITCH = 2, EXIT_TASK = 3, SAMPLE = 4, MIGRATE = 5 };

struct event {
    unsigned long long ns;
    unsigned long long start_ns;
    unsigned int type;
    unsigned int cpu;
    unsigned int tid;
    unsigned int next;
    unsigned int target;
    unsigned int prev;
};
