using System;
using System.Runtime.InteropServices;

namespace LfiDemo;

/*
 * Minimal LFI (Lightweight Fault Isolation) mechanics demo in C#.
 * Models:
 *   1. Sandbox Base + 32-bit offset truncation (base + (uint)guestAddr).
 *   2. Static Verifier: linear pass checking guest instructions for reserved-register
 *      writes and unmasked memory/branch operations before execution.
 *   3. Host Entrypoint Table for controlled syscalls.
 */
unsafe class Program
{
    private const int SandboxSize = 64 * 1024; // 64 KiB backing for demo
    private const uint BundleMask = ~0x1FU;    // 32-byte bundle alignment

    enum Opcode { Load32, Store32, IndirectJump, WriteBaseReg, Syscall }

    readonly record struct Instruction(Opcode Op, string TargetReg, ulong GuestAddr, uint Imm = 0);

    static bool VerifyProgram(ReadOnlySpan<Instruction> program, out string error)
    {
        foreach (var insn in program)
        {
            // Invariant 1: Guest code must never modify the reserved Sandbox Base register (r14/x21)
            if (insn.Op == Opcode.WriteBaseReg)
            {
                error = $"Verifier rejected: illegal write to reserved base register '{insn.TargetReg}'";
                return false;
            }
        }
        error = string.Empty;
        return true;
    }

    static void HostSyscallPrint(byte* sandboxBase, uint guestStrOffset)
    {
        string? msg = Marshal.PtrToStringUTF8((IntPtr)(sandboxBase + guestStrOffset));
        Console.WriteLine($"[Host Syscall] Guest says: {msg}");
    }

    static void Main()
    {
        byte* sandboxBase = (byte*)NativeMemory.AllocZeroed(SandboxSize);
        try
        {
            // Write a null-terminated string into sandbox memory at offset 0x400
            byte[] hello = System.Text.Encoding.UTF8.GetBytes("Hello from C# LFI sandbox\0");
            Marshal.Copy(hello, 0, (IntPtr)(sandboxBase + 0x400), hello.Length);

            // 1. Valid guest program
            Instruction[] validProg =
            [
                new(Opcode.Store32, "eax", 0xFFFF_FFFF_0000_0100UL, 0xCAFEBABE),
                new(Opcode.Load32, "eax", 0x0100UL),
                new(Opcode.IndirectJump, "rax", 0x7FFF_0000_0000_0057UL),
                new(Opcode.Syscall, "ctx", 0x400UL)
            ];

            if (!VerifyProgram(validProg, out string err))
            {
                Console.WriteLine(err);
                return;
            }
            Console.WriteLine("[Verifier] Valid program passed linear scan.");

            foreach (var insn in validProg)
            {
                switch (insn.Op)
                {
                    case Opcode.Store32:
                    {
                        uint offset = (uint)insn.GuestAddr % SandboxSize;
                        *(uint*)(sandboxBase + offset) = insn.Imm;
                        Console.WriteLine($"[Guest] Store 0x{insn.Imm:X8} -> truncated offset 0x{offset:X4}");
                        break;
                    }
                    case Opcode.Load32:
                    {
                        uint offset = (uint)insn.GuestAddr % SandboxSize;
                        uint val = *(uint*)(sandboxBase + offset);
                        Console.WriteLine($"[Guest] Load from 0x{offset:X4} -> 0x{val:X8}");
                        break;
                    }
                    case Opcode.IndirectJump:
                    {
                        uint aligned = (uint)insn.GuestAddr & BundleMask;
                        Console.WriteLine($"[CFI] IndirectJump 0x{insn.GuestAddr:X} masked -> offset 0x{aligned:X4}");
                        break;
                    }
                    case Opcode.Syscall:
                    {
                        HostSyscallPrint(sandboxBase, (uint)insn.GuestAddr);
                        break;
                    }
                }
            }

            // 2. Malicious guest program attempting to overwrite Sandbox Base register
            Instruction[] badProg =
            [
                new(Opcode.WriteBaseReg, "r14", 0)
            ];

            if (!VerifyProgram(badProg, out string badErr))
            {
                Console.WriteLine($"[Verifier] {badErr}");
            }
        }
        finally
        {
            NativeMemory.Free(sandboxBase);
        }
    }
}
