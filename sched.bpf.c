#include "vmlinux.h"
#include <asm-generic/errno-base.h>
#include <bpf/bpf_helpers.h>
#include "event.h"

char LICENSE[] SEC("license") = "GPL";

struct {
    __uint(type, BPF_MAP_TYPE_RINGBUF);
    __uint(max_entries, 1 << 20);
} events SEC(".maps");

struct {
    __uint(type, BPF_MAP_TYPE_HASH);
    __uint(max_entries, 16384);
    __type(key, __u32);
    __type(value, __u64);
} pending SEC(".maps");

const volatile __u64 pidns_device;
const volatile __u64 pidns_inode;
const volatile __u32 local_tid;
__u32 kernel_tid;
__u32 target_exited;

__u64 attempted;
__u64 dropped;
__u64 duplicates;
__u64 insert_failures;
__u64 reversed;
__u64 pending_exits;

static __always_inline void emit(struct event *row)
{
    __sync_fetch_and_add(&attempted, 1);
    if (bpf_ringbuf_output(&events, row, sizeof(*row), BPF_RB_NO_WAKEUP) < 0)
        __sync_fetch_and_add(&dropped, 1);
}

static __always_inline int should_track(__u32 tid)
{
    return !local_tid || (kernel_tid && tid == kernel_tid && !target_exited);
}

SEC("tracepoint/sched/sched_wakeup")
int on_wakeup(struct trace_event_raw_sched_wakeup_template *ctx)
{
    struct event row = {};
    row.type = WAKE;
    row.ns = bpf_ktime_get_ns();
    row.cpu = bpf_get_smp_processor_id();
    row.tid = ctx->pid;
    if (!should_track(row.tid))
        return 0;
    row.target = ctx->target_cpu;

    long rc = bpf_map_update_elem(&pending, &row.tid, &row.ns, BPF_NOEXIST);
    if (rc == -EEXIST)
        __sync_fetch_and_add(&duplicates, 1);
    else if (rc < 0)
        __sync_fetch_and_add(&insert_failures, 1);

    emit(&row);
    return 0;
}

SEC("tracepoint/sched/sched_switch")
int on_switch(struct trace_event_raw_sched_switch *ctx)
{
    struct event row = {};
    row.type = SWITCH;
    row.ns = bpf_ktime_get_ns();
    row.cpu = bpf_get_smp_processor_id();
    row.prev = ctx->prev_pid;
    row.next = ctx->next_pid;
    if (local_tid && (!kernel_tid || target_exited))
        return 0;
    emit(&row);

    if (!should_track(row.next))
        return 0;

    __u64 *start = bpf_map_lookup_elem(&pending, &row.next);
    if (!start)
        return 0;

    row.start_ns = *start;
    if (bpf_map_delete_elem(&pending, &row.next) < 0)
        return 0;
    if (row.ns < row.start_ns) {
        __sync_fetch_and_add(&reversed, 1);
        return 0;
    }

    row.type = SAMPLE;
    row.tid = row.next;
    emit(&row);
    return 0;
}

SEC("tracepoint/sched/sched_migrate_task")
int on_migrate(struct trace_event_raw_sched_migrate_task *ctx)
{
    const __u32 tid = ctx->pid;
    if (!should_track(tid))
        return 0;

    struct event row = {};
    row.type = MIGRATE;
    row.ns = bpf_ktime_get_ns();
    row.tid = tid;
    row.cpu = ctx->orig_cpu;
    row.target = ctx->dest_cpu;
    emit(&row);
    return 0;
}

SEC("tracepoint/sched/sched_process_exit")
int on_exit(void *ctx)
{
    struct event row = {};
    row.type = EXIT_TASK;
    row.ns = bpf_ktime_get_ns();
    row.cpu = bpf_get_smp_processor_id();
    row.tid = (__u32)bpf_get_current_pid_tgid();
    if (!should_track(row.tid))
        return 0;

    if (bpf_map_delete_elem(&pending, &row.tid) == 0)
        __sync_fetch_and_add(&pending_exits, 1);

    emit(&row);
    if (local_tid)
        target_exited = 1;
    return 0;
}

SEC("tracepoint/syscalls/sys_enter_getpid")
int resolve_tid(void *ctx)
{
    if (!local_tid || kernel_tid)
        return 0;

    struct bpf_pidns_info info = {};
    if (bpf_get_ns_current_pid_tgid(pidns_device, pidns_inode,
                                   &info, sizeof(info)) == 0
        && info.pid == local_tid)
        kernel_tid = (__u32)bpf_get_current_pid_tgid();

    return 0;
}
