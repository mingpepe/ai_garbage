#define _GNU_SOURCE
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <signal.h>
#include <setjmp.h>

/*
 * Minimal LFI (Lightweight Fault Isolation) mechanics demo in C.
 * Models:
 *   1. 4 GiB virtual sandbox + PROT_NONE guard regions (zero physical RAM until touched).
 *   2. 32-bit pointer truncation: sandbox_base + (uint32_t)guest_addr.
 *   3. Read-only Host Entrypoint Table at negative offset of Context pointer.
 *   4. Bundle-aligned indirect branch masking.
 */

#define SANDBOX_SIZE      (4ULL * 1024 * 1024 * 1024) /* 4 GiB */
#define GUARD_SIZE        (64ULL * 1024)              /* 64 KiB guard region */
#define TOTAL_MAP_SIZE    (GUARD_SIZE + SANDBOX_SIZE + GUARD_SIZE)
#define BUNDLE_MASK       (~0x1FU)                    /* 32-byte bundle alignment */

typedef void (*host_syscall_fn)(const char *msg);

typedef struct {
    host_syscall_fn sys_print;
} HostEntryTable;

typedef struct {
    /* Host places read-only entrypoint table at negative offset from ctx */
    HostEntryTable entries;
    uint8_t *sandbox_base;
    uint32_t guest_sp;
} LfiContext;

static sigjmp_buf fault_jmp;
static volatile sig_atomic_t fault_caught = 0;

static void segv_handler(int sig, siginfo_t *si, void *uctx) {
    (void)sig;
    (void)uctx;
    fault_caught = 1;
    printf("[Host] Caught hardware SIGSEGV at fault_addr=%p\n", si->si_addr);
    siglongjmp(fault_jmp, 1);
}

static void host_sys_print(const char *msg) {
    printf("[Host Syscall] Guest says: %s\n", msg);
}

/* LFI memory write: truncates arbitrary 64-bit guest_ptr to 32-bit offset */
static inline void lfi_store_u32(uint8_t *sandbox_base, uint64_t guest_ptr, uint32_t val) {
    uint32_t offset = (uint32_t)guest_ptr;
    *(volatile uint32_t *)(sandbox_base + offset) = val;
}

static inline uint32_t lfi_load_u32(uint8_t *sandbox_base, uint64_t guest_ptr) {
    uint32_t offset = (uint32_t)guest_ptr;
    return *(volatile uint32_t *)(sandbox_base + offset);
}

/* LFI indirect branch target masking: forces target into 4 GiB sandbox & 32B bundle boundary */
static inline uint8_t *lfi_mask_branch(uint8_t *sandbox_base, uint64_t target) {
    uint32_t aligned_offset = (uint32_t)target & BUNDLE_MASK;
    return sandbox_base + aligned_offset;
}

int main(void) {
    struct sigaction sa = {0};
    sa.sa_sigaction = segv_handler;
    sa.sa_flags = SA_SIGINFO;
    sigaction(SIGSEGV, &sa, NULL);

    /* Reserve [Guard | 4 GiB Sandbox | Guard] in virtual address space */
    uint8_t *raw = mmap(NULL, TOTAL_MAP_SIZE, PROT_NONE,
                        MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
    if (raw == MAP_FAILED) {
        perror("mmap");
        return 1;
    }

    uint8_t *sandbox_base = raw + GUARD_SIZE;
    /* Enable R/W only on the first 64 KiB of the sandbox for demo */
    if (mprotect(sandbox_base, 64 * 1024, PROT_READ | PROT_WRITE) != 0) {
        perror("mprotect");
        return 1;
    }

    LfiContext ctx = {
        .entries = { .sys_print = host_sys_print },
        .sandbox_base = sandbox_base,
        .guest_sp = 0x1000
    };

    /* 1. Normal sandboxed memory access */
    uint64_t normal_ptr = 0x100;
    lfi_store_u32(sandbox_base, normal_ptr, 0xDEADBEEF);
    printf("[Guest] Read back 0x%X from offset 0x%X\n",
           lfi_load_u32(sandbox_base, normal_ptr), (uint32_t)normal_ptr);

    /* 2. Malicious 64-bit pointer attempting to escape sandbox */
    uint64_t malicious_ptr = 0xFFFFFFFF00000200ULL;
    lfi_store_u32(sandbox_base, malicious_ptr, 0xCAFEBABE);
    printf("[Guest] Malicious ptr 0x%llX truncated to offset 0x%X -> value 0x%X\n",
           (unsigned long long)malicious_ptr,
           (uint32_t)malicious_ptr,
           lfi_load_u32(sandbox_base, 0x200));

    /* 3. Indirect branch masking */
    uint64_t bad_target = 0x7FFF123456780057ULL;
    uint8_t *safe_target = lfi_mask_branch(sandbox_base, bad_target);
    printf("[CFI] Target 0x%llX masked to %p (offset 0x%lX)\n",
           (unsigned long long)bad_target,
           (void *)safe_target,
           (unsigned long)(safe_target - sandbox_base));

    /* 4. Host syscall via Context Entrypoint Table */
    ctx.entries.sys_print("Hello from LFI sandbox");

    /* 5. Guard region hardware fault (e.g. negative fixed offset from base) */
    if (sigsetjmp(fault_jmp, 1) == 0) {
        printf("[Guest] Attempting access into lower guard region...\n");
        volatile uint32_t *guard_ptr = (volatile uint32_t *)(sandbox_base - 16);
        *guard_ptr = 0x1234;
    } else {
        printf("[Host] Recovered from guard-page fault safely.\n");
    }

    munmap(raw, TOTAL_MAP_SIZE);
    return 0;
}
