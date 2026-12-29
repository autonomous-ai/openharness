// The breadcrumb record kept in RTC memory (last_words.c owns the memory): what each task was doing, when,
// and the panic's backtrace. Pure data and text, so it is host-tested; nothing here touches the IDF.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define CR_MAGIC 0x43524248u   // "CRBH": the layout with the panic's start, its faulting address, the bus timeouts and usj.reset
#define CR_PCS 12              // backtrace entries kept
#define CR_SLOTS 3             // one phase per task that can hang on its own
#define CR_NAME 12

typedef struct {
    char     name[CR_NAME];    // the phase, e.g. "ota.write"; empty = never set
    uint32_t ms;               // uptime when it was set
} cr_slot_t;

typedef struct {
    uint32_t  magic;
    uint32_t  up_ms;           // uptime at the latest breadcrumb: the device was alive at least this long
    uint32_t  rx_ms;           // uptime of the last byte from the cable
    uint32_t  free_int;        // internal heap free / lowest-ever, sampled with the breadcrumbs
    uint32_t  min_int;
    uint32_t  panicked;        // the panic handler ran (and filled pc[])
    uint32_t  npc;
    uint32_t  pc[CR_PCS];
    cr_slot_t slot[CR_SLOTS];
    // The panic's start, per core, written by the panic hook before IDF arms the LP watchdog or prints a byte: a
    // panic that hangs before its backtrace still names itself (#4851).
    uint32_t  began[2];        // that core entered the panic
    uint32_t  cause[2];        // its trap: an exception code, or CR_CAUSE_IRQ | IDF's panic interrupt number
    uint32_t  at[2];           // the PC in its trap frame
    uint32_t  seen[2];         // the other core's PC at that moment, from assist_debug's live record (0 = none)
    uint32_t  addr[2];         // its trap value (mtval): the address an access fault or misaligned access faulted on
    uint32_t  bus;             // the P4's core bus timeouts then (HP_SYSTEM_CORE_TIMEOUT_INT_RAW, bits 0-5: core 0/1
                               // AHB, IBUS, DBUS): a register that never answers ends as a bus error, an access fault
    uint32_t  usj_reset;       // usj.reset: the hook took the LP watchdog's system reset at once on a fault in the block
} crash_record_t;

#define CR_CAUSE_IRQ 0x80000000u   // the trap was an interrupt (a watchdog, a cache error, the stack guard)

// The USB-Serial-JTAG block's registers (last_words.c checks these against the SoC's): [base, LEDC's base).
#define CR_USJ_BASE 0x500D2000u
#define CR_USJ_END  0x500D3000u

// A load or store access fault inside the USB-Serial-JTAG block (#4851). IDF's panic prints through that same block,
// stalls on it and never reaches its reboot, so the panic hook resets at once instead (usj.reset): by the LP watchdog's
// system reset, which also resets the block; a CPU reset alone leaves it wedged and every boot faults again (0.1.36). Always inlined: it runs in the
// panic hook, from IRAM, possibly with the flash cache off.
static inline __attribute__((always_inline)) bool cr_usj_fault(uint32_t cause, uint32_t addr)
{
    return (cause == 5 || cause == 7) && addr >= CR_USJ_BASE && addr < CR_USJ_END;
}

// The panic hook's step on `core` (0 or 1): the first panic per core goes into the record (a valid one; before the
// boot sets it up there is none), the bus bits add up, and the answer is whether to reset at once. That answer is the
// current trap's own: a second fault inside the first panic, its print faulting on the block, must reset too.
static inline __attribute__((always_inline)) bool cr_panic_began(crash_record_t *r, unsigned core, uint32_t cause,
                                                                 uint32_t at, uint32_t addr, uint32_t seen, uint32_t bus)
{
    if (r->magic == CR_MAGIC && !r->began[core]) {
        r->cause[core] = cause;
        r->at[core] = at;
        r->addr[core] = addr;
        r->seen[core] = seen;
        r->began[core] = 1;
    }
    if (r->magic == CR_MAGIC) r->bus |= bus;
    const bool usj = cr_usj_fault(cause, addr);
    if (usj && r->magic == CR_MAGIC) r->usj_reset = 1;
    return usj;
}

void cr_init(crash_record_t *r);
bool cr_valid(const crash_record_t *r);
void cr_phase(crash_record_t *r, unsigned slot, const char *phase, uint32_t now_ms);
// Text for the daemon's log, one '\n'-separated line per fact. Returns the length (always NUL-terminated).
size_t cr_format(const crash_record_t *r, char *out, size_t cap);

// What the hardware kept across the reset (wdt_pc.h): each core's raw reset code and, when the bootloader
// saved them, each core's last PC and SP.
typedef struct {
    unsigned cause[2];
    bool     have_pc;
    uint32_t pc[2];
    uint32_t sp[2];
} cr_hw_t;

// Same contract as cr_format.
size_t cr_format_hw(const cr_hw_t *hw, char *out, size_t cap);
