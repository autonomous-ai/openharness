// crash_record.c: the breadcrumb record's phases and its text for the daemon. Host-only, pure.
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "crash_record.h"
#include "wdt_pc.h"

int main(void)
{
    crash_record_t r;
    memset(&r, 0xA5, sizeof r);
    assert(!cr_valid(&r));                                  // cold RTC garbage is not a record
    cr_init(&r);
    assert(cr_valid(&r));

    char out[512];
    cr_phase(&r, 0, "ota.write", 1000);
    cr_phase(&r, 1, "render", 1200);
    cr_phase(&r, 0, "ota.verify", 1500);                   // a newer phase replaces the older one in its slot
    cr_phase(&r, 7, "bogus", 9999);                        // an unknown slot is ignored
    assert(r.up_ms == 1500 && !strcmp(r.slot[0].name, "ota.verify") && r.slot[0].ms == 1500 && r.slot[1].ms == 1200);
    r.rx_ms = 1400; r.free_int = 123456; r.min_int = 100000;
    cr_format(&r, out, sizeof out);
    assert(strstr(out, "alive until 1500 ms, last cable byte 1400 ms, internal heap 123456 free / 100000 lowest\n"));
    assert(strstr(out, "cable task: ota.verify at 1500 ms\n") && strstr(out, "render task: render at 1200 ms\n"));
    assert(!strstr(out, "voice") && !strstr(out, "panic"));

    // A long phase is cut, never overrun; a record from a torn write cannot run %s off the end.
    cr_phase(&r, 2, "a-very-long-phase-name", 1600);
    assert(strlen(r.slot[2].name) == CR_NAME - 1);
    memset(r.slot[2].name, 'x', CR_NAME);
    cr_format(&r, out, sizeof out);
    assert(strstr(out, "voice task: xxxxxxxxxxx at 1600 ms\n"));

    // The panic backtrace, most recent frame first; more frames than fit are dropped, not wrapped.
    r.panicked = 1; r.npc = 2; r.pc[0] = 0x4ff00123u; r.pc[1] = 0x40001000u;
    cr_format(&r, out, sizeof out);
    assert(strstr(out, "panic backtrace (addr2line against this build's ELF): 0x4ff00123 0x40001000\n"));

    // The panic's start, written by the panic hook before IDF arms the LP watchdog or prints (#4851): each core's trap
    // and PC, and the other core's PC at that moment. A panic that never reached its backtrace says so.
    crash_record_t p;
    cr_init(&p);
    p.began[1] = 1; p.cause[1] = CR_CAUSE_IRQ | 0x1018u; p.at[1] = 0x4ff0abcdu; p.seen[1] = 0x48012345u;
    p.began[0] = 1; p.cause[0] = CR_CAUSE_IRQ | 0x1018u; p.at[0] = 0x4ff20aaau;   // took it too, then waited; no live PC
    cr_format(&p, out, sizeof out);
    assert(strstr(out, "crumbs: core 0 panic began (addr2line against this build's ELF): the interrupt watchdog for core 1 at pc 0x4ff20aaa; core 1: no PC record\n"
                       "crumbs: core 1 panic began (addr2line against this build's ELF): the interrupt watchdog for core 1 at pc 0x4ff0abcd; core 0 at pc 0x48012345\n"
                       "crumbs: the panic stopped before its backtrace\n"));
    cr_init(&p);
    p.began[0] = 1; p.cause[0] = 2; p.at[0] = 0x48000100u; p.seen[0] = 0x4ff00200u;
    p.panicked = 1; p.npc = 1; p.pc[0] = 0x48000100u;
    cr_format(&p, out, sizeof out);
    assert(strstr(out, "crumbs: core 0 panic began (addr2line against this build's ELF): an illegal instruction at pc 0x48000100; core 1 at pc 0x4ff00200\n"));
    assert(!strstr(out, "stopped") && strstr(out, "panic backtrace"));
    // An access fault or a misaligned access names the address it faulted on (the trap's mtval): which register or
    // which memory, what the PC alone cannot say (#4851's 0.1.34 hang). Other traps' mtval is no address.
    p.cause[0] = 5; p.at[0] = 0x480075d6u; p.addr[0] = 0x500d2000u; p.seen[0] = 0x4ff2fb22u;
    cr_format(&p, out, sizeof out);
    assert(strstr(out, "crumbs: core 0 panic began (addr2line against this build's ELF): a load access fault on address "
                       "0x500d2000 at pc 0x480075d6; core 1 at pc 0x4ff2fb22\n"));
    p.cause[0] = 7; cr_format(&p, out, sizeof out);
    assert(strstr(out, ": a store access fault on address 0x500d2000 at pc 0x480075d6;"));
    p.cause[0] = 1; cr_format(&p, out, sizeof out);
    assert(strstr(out, ": an instruction access fault on address 0x500d2000 at pc"));
    p.cause[0] = 4; cr_format(&p, out, sizeof out);
    assert(strstr(out, ": a misaligned load on address 0x500d2000 at pc"));
    p.cause[0] = 6; cr_format(&p, out, sizeof out);
    assert(strstr(out, ": a misaligned store on address 0x500d2000 at pc"));
    p.cause[0] = 2; p.addr[0] = 0x0000ffffu; cr_format(&p, out, sizeof out);   // mtval holds the instruction's bits
    assert(strstr(out, ": an illegal instruction at pc 0x480075d6;") && !strstr(out, "on address"));
    p.cause[0] = CR_CAUSE_IRQ | 24u; cr_format(&p, out, sizeof out);
    assert(strstr(out, ": the interrupt watchdog for core 0 at pc") && !strstr(out, "on address"));
    p.cause[0] = 13; cr_format(&p, out, sizeof out);
    assert(strstr(out, ": exception 13 at pc"));
    p.cause[0] = CR_CAUSE_IRQ | 30u; cr_format(&p, out, sizeof out);
    assert(strstr(out, ": interrupt 30 at pc"));

    // The P4's core bus timeouts at the panic's start (#4851): a register that never answers ends as a bus error, which
    // the core takes as an access fault. The raw bits name which core and which bus timed out, or that none did.
    cr_init(&p);
    p.began[0] = 1; p.cause[0] = 5; p.at[0] = 0x48001000u; p.addr[0] = 0x3fff0000u;
    cr_format(&p, out, sizeof out);
    assert(strstr(out, "crumbs: no bus timeout at the panic\n"));
    p.bus = (1u << 1) | (1u << 4);                          // core 1 AHB, core 0 DBUS
    cr_format(&p, out, sizeof out);
    assert(strstr(out, "crumbs: bus timeout at the panic: core 1 AHB, core 0 DBUS\n") && !strstr(out, "no bus timeout"));
    p.bus = 0xffu;                                          // bits past the six are not timeouts
    cr_format(&p, out, sizeof out);
    assert(strstr(out, "crumbs: bus timeout at the panic: core 0 AHB, core 1 AHB, core 0 IBUS, core 1 IBUS, core 0 DBUS, core 1 DBUS\n"));
    cr_init(&p);
    cr_format(&p, out, sizeof out);
    assert(!strstr(out, "bus timeout"));                    // no panic began: no bus line

    // A data access fault inside the USB-Serial-JTAG block [0x500d2000, 0x500d3000) (#4851): the panic's print goes
    // through that same block and stalls, so the hook resets at once. Only loads and stores, only inside the block.
    assert(cr_usj_fault(5, 0x500d2000u) && cr_usj_fault(7, 0x500d2ffcu));
    assert(!cr_usj_fault(5, 0x500d1ffcu) && !cr_usj_fault(5, 0x500d3000u));   // SPI3 below, LEDC above
    assert(!cr_usj_fault(1, 0x500d2000u) && !cr_usj_fault(4, 0x500d2001u) && !cr_usj_fault(6, 0x500d2001u));
    assert(!cr_usj_fault(CR_CAUSE_IRQ | 5u, 0x500d2000u) && !cr_usj_fault(2, 0x500d2000u));
    // Its boot text names the action (usj.reset) only when the hook took it: the LP watchdog's system reset, armed at
    // once, without the panic's print (#4851). A fault on the block without it (a hang, older firmware) stopped there.
    cr_init(&p);
    p.began[0] = 1; p.cause[0] = 5; p.at[0] = 0x480075d6u; p.addr[0] = 0x500d2000u; p.seen[0] = 0x4ff23ae6u;
    p.usj_reset = 1;
    cr_format(&p, out, sizeof out);
    assert(strstr(out, "crumbs: usj.reset: a fault in the USB-Serial-JTAG block reset the Pro at once, without the panic's print\n"));
    assert(!strstr(out, "stopped before"));
    p.usj_reset = 0;
    cr_format(&p, out, sizeof out);
    assert(!strstr(out, "usj.reset") && strstr(out, "crumbs: the panic stopped before its backtrace\n"));
    p.addr[0] = 0x3fff0000u;
    cr_format(&p, out, sizeof out);
    assert(!strstr(out, "USB-Serial-JTAG") && strstr(out, "crumbs: the panic stopped before its backtrace\n"));

    // The panic hook's step (cr_panic_began): the first panic per core is kept, and whether to reset at once is the
    // current trap's own call, never the record's. A task-watchdog panic whose print then faults on the block resets
    // too, else the same hang comes back; and so does a fault before the boot set the record up.
    cr_init(&p);
    assert(!cr_panic_began(&p, 0, CR_CAUSE_IRQ | 24u, 0x40000100u, 0, 0x4ff00010u, 0));
    assert(p.began[0] && p.cause[0] == (CR_CAUSE_IRQ | 24u) && p.seen[0] == 0x4ff00010u && !p.began[1]);
    assert(!p.usj_reset);
    assert(cr_panic_began(&p, 0, 5, 0x480075d6u, 0x500d2000u, 0, 1u << 4));      // the nested fault on the block
    assert(p.cause[0] == (CR_CAUSE_IRQ | 24u) && p.at[0] == 0x40000100u && p.bus == (1u << 4));   // first kept, bus kept
    assert(p.usj_reset);                                                         // the hook resets: the record says so
    assert(!cr_panic_began(&p, 1, 2, 0x40000200u, 0, 0, 1u << 1));
    assert(p.began[1] && p.cause[1] == 2 && p.bus == ((1u << 4) | (1u << 1)));
    memset(&p, 0, sizeof p);                                                     // no record yet: nothing written
    assert(cr_panic_began(&p, 0, 7, 0x48000000u, 0x500d2004u, 0, 1u));
    assert(!p.began[0] && !p.bus && !p.usj_reset);

    // usj.reset across the reset (#4851): the record the hook writes is all the next boot has (RTC memory survives the
    // LP watchdog's reset, its bytes as they were). That boot finds it valid and speaks the kind, the fault and its PC,
    // in the lines the daemon writes to its dial log.
    {
        crash_record_t hook;
        cr_init(&hook);
        assert(cr_panic_began(&hook, 0, 5, 0x480075d6u, 0x500d2000u, 0x4ff23b64u, 1u));
        crash_record_t after;
        memcpy(&after, &hook, sizeof after);   // the reset: nothing but the bytes carries over
        assert(cr_valid(&after) && after.usj_reset);
        cr_format(&after, out, sizeof out);
        assert(strstr(out, "crumbs: usj.reset: a fault in the USB-Serial-JTAG block reset the Pro at once"));
        assert(strstr(out, "a load access fault on address 0x500d2000 at pc 0x480075d6; core 1 at pc 0x4ff23b64\n"));
        assert(strstr(out, "crumbs: bus timeout at the panic: core 0 AHB\n"));
        assert(!strstr(out, "stopped before"));
    }

    r.npc = CR_PCS + 1;
    assert(!cr_valid(&r));

    // Too small an output buffer: truncated, terminated, no overrun.
    char tiny[16];
    memset(tiny, 'Z', sizeof tiny);
    size_t n = cr_format(&r, tiny, sizeof tiny);
    assert(n < sizeof tiny && tiny[n] == '\0');
    assert(cr_format(&r, tiny, 0) == 0);

    // The hardware record: a hang that never reached the panic handler (a hardware watchdog, a lockup) leaves
    // only what the CPU kept: each core's last PC and SP, which the bootloader copies into LP store registers.
    assert(wdt_pc_is_watchdog(0x07) && wdt_pc_is_watchdog(0x09) && wdt_pc_is_watchdog(0x0B));
    assert(wdt_pc_is_watchdog(0x0D) && wdt_pc_is_watchdog(0x10) && wdt_pc_is_watchdog(0x12) && wdt_pc_is_watchdog(0x1A));
    assert(!wdt_pc_is_watchdog(0x01) && !wdt_pc_is_watchdog(0x03) && !wdt_pc_is_watchdog(0x0C));   // power-on, software
    assert(!wdt_pc_is_watchdog(0x0F) && !wdt_pc_is_watchdog(0x17) && !wdt_pc_is_watchdog(0));      // brownout, USB, none
    uint32_t st[WDT_PC_WORDS] = { 0 };
    assert(!wdt_pc_valid(st));                              // power-on: the LP store registers read 0
    st[WDT_PC_PC0] = 0x4ff0abcdu; st[WDT_PC_SP0] = 0x4ff7f000u; st[WDT_PC_PC1] = 0x40001234u; st[WDT_PC_SP1] = 0x4ff6e000u;
    wdt_pc_seal(st);
    assert(wdt_pc_valid(st));
    st[WDT_PC_PC1] ^= 4;                                    // one word changed after the seal: not a record
    assert(!wdt_pc_valid(st));
    st[WDT_PC_PC1] ^= 4;

    cr_hw_t hw = { .cause = { 0x07, 0x0B }, .have_pc = true,
                   .pc = { 0x4ff0abcdu, 0x40001234u }, .sp = { 0x4ff7f000u, 0x4ff6e000u } };
    cr_format_hw(&hw, out, sizeof out);
    assert(!strcmp(out, "crumbs: hardware reset: core 0 by the HP watchdog (core reset, 0x07), core 1 by the HP watchdog (CPU reset, 0x0b)\n"
                        "crumbs: hardware record (addr2line against this build's ELF): core 0 pc 0x4ff0abcd sp 0x4ff7f000, core 1 pc 0x40001234 sp 0x4ff6e000\n"));
    // A sealed record of zeros is a recorder that was off, not an address: said so, never "pc 0x00000000" (#4851).
    cr_hw_t off = { .cause = { 0x10, 0x10 }, .have_pc = true };
    cr_format_hw(&off, out, sizeof out);
    assert(!strcmp(out, "crumbs: hardware reset: core 0 by the LP watchdog (system reset, 0x10), core 1 by the LP watchdog (system reset, 0x10)\n"
                        "crumbs: no PC record\n"));
    hw.have_pc = false; hw.cause[0] = 0x12; hw.cause[1] = 0x55;   // an old bootloader: the cause alone; an unknown code by number
    cr_format_hw(&hw, out, sizeof out);
    assert(!strcmp(out, "crumbs: hardware reset: core 0 by the super watchdog (0x12), core 1 by reset code 0x55\n"));
    memset(tiny, 'Z', sizeof tiny);
    n = cr_format_hw(&hw, tiny, sizeof tiny);
    assert(n < sizeof tiny && tiny[n] == '\0');
    puts("test_crash_record: ok");
    return 0;
}
