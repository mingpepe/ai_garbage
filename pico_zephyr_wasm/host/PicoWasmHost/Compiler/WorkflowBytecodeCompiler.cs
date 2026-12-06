using System.Buffers.Binary;
using System.Text;
using System.Text.Json;
using PicoWasmHost.Models;

namespace PicoWasmHost.Compiler;

public enum VmOpcode : byte
{
    Nop = 0x00,
    WriteReg = 0x01,
    ReadReg = 0x02,
    DelayMs = 0x03,
    SetImm = 0x04,
    Alu = 0x05,
    Jz = 0x06,
    Jmp = 0x07,
    Emit = 0x08,
    Halt = 0xFF,
}

public enum AluOp : byte
{
    Add = 0x01,
    Sub = 0x02,
    And = 0x03,
    Or = 0x04,
    Xor = 0x05,
    Eq = 0x06,
    Ne = 0x07,
    Lt = 0x08,
    Gt = 0x09,
    Le = 0x0A,
    Ge = 0x0B,
}

public record struct VmInstruction(VmOpcode Op, byte A, byte B, byte C, int Imm);

public sealed class WorkflowBytecodeCompiler
{
    private const byte ScratchCondReg = 63;
    private const int MaxUserVars = 63;

    private readonly Dictionary<string, byte> _vars = new(StringComparer.Ordinal);
    private readonly List<VmInstruction> _instructions = [];

    public IReadOnlyDictionary<string, byte> VariableSlots => _vars;

    public byte[] Compile(WorkflowDocument doc)
    {
        _vars.Clear();
        _instructions.Clear();

        CompileBlock(doc.Steps);

        if (_instructions.Count == 0 || _instructions[^1].Op != VmOpcode.Halt)
        {
            _instructions.Add(new VmInstruction(VmOpcode.Halt, 0, 0, 0, 0));
        }

        if (_instructions.Count > 512)
        {
            throw new InvalidOperationException($"Compiled program exceeds 512 instructions ({_instructions.Count}).");
        }

        byte[] buffer = new byte[_instructions.Count * 8];
        for (int i = 0; i < _instructions.Count; i++)
        {
            int off = i * 8;
            VmInstruction ins = _instructions[i];
            buffer[off] = (byte)ins.Op;
            buffer[off + 1] = ins.A;
            buffer[off + 2] = ins.B;
            buffer[off + 3] = ins.C;
            BinaryPrimitives.WriteInt32LittleEndian(buffer.AsSpan(off + 4, 4), ins.Imm);
        }

        return buffer;
    }

    private byte GetOrAllocateVar(string? name)
    {
        if (string.IsNullOrWhiteSpace(name))
        {
            throw new FormatException("Variable name must not be empty.");
        }
        if (_vars.TryGetValue(name, out byte idx))
        {
            return idx;
        }
        if (_vars.Count >= MaxUserVars)
        {
            throw new InvalidOperationException("Exceeded 63 virtual registers (R0..R62).");
        }
        byte allocated = (byte)_vars.Count;
        _vars[name] = allocated;
        return allocated;
    }

    private byte RequireExistingVar(string? name)
    {
        if (string.IsNullOrWhiteSpace(name) || !_vars.TryGetValue(name, out byte idx))
        {
            throw new KeyNotFoundException($"Undefined workflow variable '{name}'.");
        }
        return idx;
    }

    private void CompileBlock(List<WorkflowStep>? steps)
    {
        if (steps is null)
        {
            return;
        }

        foreach (WorkflowStep step in steps)
        {
            CompileStep(step);
        }
    }

    private void CompileStep(WorkflowStep step)
    {
        switch (step.Op.Trim().ToLowerInvariant())
        {
            case "write_reg":
            {
                byte i2cAddr = checked((byte)(NumericParser.ParseInt(step.Addr, "addr") & 0x7F));
                byte regAddr = checked((byte)(NumericParser.ParseInt(step.Reg, "reg") & 0xFF));
                if (!string.IsNullOrWhiteSpace(step.FromVar))
                {
                    byte srcReg = RequireExistingVar(step.FromVar);
                    _instructions.Add(new VmInstruction(VmOpcode.WriteReg, i2cAddr, regAddr, 1, srcReg));
                }
                else
                {
                    int val = NumericParser.ParseInt(step.Value, "value") & 0xFF;
                    _instructions.Add(new VmInstruction(VmOpcode.WriteReg, i2cAddr, regAddr, 0, val));
                }
                break;
            }

            case "read_reg":
            {
                byte dstReg = GetOrAllocateVar(step.SaveAs);
                byte i2cAddr = checked((byte)(NumericParser.ParseInt(step.Addr, "addr") & 0x7F));
                byte regAddr = checked((byte)(NumericParser.ParseInt(step.Reg, "reg") & 0xFF));
                _instructions.Add(new VmInstruction(VmOpcode.ReadReg, dstReg, i2cAddr, regAddr, 0));
                break;
            }

            case "delay_ms":
            {
                if (!string.IsNullOrWhiteSpace(step.Var))
                {
                    byte srcReg = RequireExistingVar(step.Var);
                    _instructions.Add(new VmInstruction(VmOpcode.DelayMs, srcReg, 0, 1, 0));
                }
                else
                {
                    int ms = step.Ms ?? throw new FormatException("delay_ms requires 'ms' or 'var'.");
                    _instructions.Add(new VmInstruction(VmOpcode.DelayMs, 0, 0, 0, ms));
                }
                break;
            }

            case "set_var":
            {
                byte dstReg = GetOrAllocateVar(step.Name);
                int val = NumericParser.ParseInt(step.Value, "value");
                _instructions.Add(new VmInstruction(VmOpcode.SetImm, dstReg, 0, 0, val));
                break;
            }

            case "compute":
            {
                byte dstReg = GetOrAllocateVar(step.Target);
                byte lhsReg = RequireExistingVar(step.Lhs);
                AluOp op = ParseAluOp(step.Alu);
                (bool isReg, int rhsVal) = ParseRhsOperand(step.Rhs);
                byte modeByte = (byte)((byte)op | (isReg ? 0x80 : 0x00));
                _instructions.Add(new VmInstruction(VmOpcode.Alu, dstReg, lhsReg, modeByte, rhsVal));
                break;
            }

            case "emit":
            {
                byte tag = checked((byte)(step.Tag ?? 0));
                if (!string.IsNullOrWhiteSpace(step.Var))
                {
                    byte srcReg = RequireExistingVar(step.Var);
                    _instructions.Add(new VmInstruction(VmOpcode.Emit, tag, srcReg, 0, 0));
                }
                else
                {
                    int val = NumericParser.ParseInt(step.Value, "value");
                    _instructions.Add(new VmInstruction(VmOpcode.Emit, tag, 0, 1, val));
                }
                break;
            }

            case "if":
            {
                WorkflowCondition cond = step.Condition
                    ?? throw new FormatException("'if' step requires a 'condition' object.");

                EmitConditionIntoScratch(cond);

                int jzIndex = _instructions.Count;
                _instructions.Add(new VmInstruction(VmOpcode.Jz, ScratchCondReg, 0, 0, 0));

                CompileBlock(step.Then);

                if (step.Else is { Count: > 0 })
                {
                    int jmpEndIndex = _instructions.Count;
                    _instructions.Add(new VmInstruction(VmOpcode.Jmp, 0, 0, 0, 0));

                    int elseStartPc = _instructions.Count;
                    _instructions[jzIndex] = _instructions[jzIndex] with { Imm = elseStartPc };

                    CompileBlock(step.Else);

                    int endIfPc = _instructions.Count;
                    _instructions[jmpEndIndex] = _instructions[jmpEndIndex] with { Imm = endIfPc };
                }
                else
                {
                    int endIfPc = _instructions.Count;
                    _instructions[jzIndex] = _instructions[jzIndex] with { Imm = endIfPc };
                }
                break;
            }

            case "return":
            {
                if (!string.IsNullOrWhiteSpace(step.Var))
                {
                    byte srcReg = RequireExistingVar(step.Var);
                    _instructions.Add(new VmInstruction(VmOpcode.Halt, 1, srcReg, 0, 0));
                }
                else
                {
                    int val = step.Value is not null ? NumericParser.ParseInt(step.Value, "value") : 0;
                    _instructions.Add(new VmInstruction(VmOpcode.Halt, 0, 0, 0, val));
                }
                break;
            }

            default:
                throw new NotSupportedException($"Unsupported workflow operation '{step.Op}'.");
        }
    }

    private void EmitConditionIntoScratch(WorkflowCondition cond)
    {
        byte lhsReg = RequireExistingVar(cond.Lhs);
        (bool rhsIsReg, int rhsVal) = ParseRhsOperand(cond.Rhs);
        byte regFlag = rhsIsReg ? (byte)0x80 : (byte)0x00;
        string cmp = cond.Cmp.Trim().ToLowerInvariant();

        switch (cmp)
        {
            case "eq" or "==":
                _instructions.Add(new VmInstruction(VmOpcode.Alu, ScratchCondReg, lhsReg, (byte)((byte)AluOp.Eq | regFlag), rhsVal));
                break;
            case "ne" or "!=":
                _instructions.Add(new VmInstruction(VmOpcode.Alu, ScratchCondReg, lhsReg, (byte)((byte)AluOp.Ne | regFlag), rhsVal));
                break;
            case "lt" or "<":
                _instructions.Add(new VmInstruction(VmOpcode.Alu, ScratchCondReg, lhsReg, (byte)((byte)AluOp.Lt | regFlag), rhsVal));
                break;
            case "gt" or ">":
                _instructions.Add(new VmInstruction(VmOpcode.Alu, ScratchCondReg, lhsReg, (byte)((byte)AluOp.Gt | regFlag), rhsVal));
                break;
            case "le" or "<=":
                _instructions.Add(new VmInstruction(VmOpcode.Alu, ScratchCondReg, lhsReg, (byte)((byte)AluOp.Le | regFlag), rhsVal));
                break;
            case "ge" or ">=":
                _instructions.Add(new VmInstruction(VmOpcode.Alu, ScratchCondReg, lhsReg, (byte)((byte)AluOp.Ge | regFlag), rhsVal));
                break;
            case "bit_set":
                // R63 = (lhs & rhs); JZ checks R63 == 0, so non-zero enters 'then'
                _instructions.Add(new VmInstruction(VmOpcode.Alu, ScratchCondReg, lhsReg, (byte)((byte)AluOp.And | regFlag), rhsVal));
                break;
            case "bit_clear":
                // R63 = (lhs & rhs); R63 = (R63 == 0)
                _instructions.Add(new VmInstruction(VmOpcode.Alu, ScratchCondReg, lhsReg, (byte)((byte)AluOp.And | regFlag), rhsVal));
                _instructions.Add(new VmInstruction(VmOpcode.Alu, ScratchCondReg, ScratchCondReg, (byte)AluOp.Eq, 0));
                break;
            default:
                throw new NotSupportedException($"Unsupported condition operator '{cond.Cmp}'.");
        }
    }

    private (bool IsReg, int Value) ParseRhsOperand(JsonElement? elem)
    {
        if (elem is null)
        {
            throw new FormatException("Missing RHS operand.");
        }
        return ParseRhsOperand(elem.Value);
    }

    private (bool IsReg, int Value) ParseRhsOperand(JsonElement elem)
    {
        if (elem.ValueKind == JsonValueKind.String)
        {
            string s = elem.GetString()!.Trim();
            if (s.StartsWith('$'))
            {
                return (true, RequireExistingVar(s[1..]));
            }
            if (_vars.TryGetValue(s, out byte varIdx))
            {
                return (true, varIdx);
            }
        }
        return (false, NumericParser.ParseInt(elem, "rhs"));
    }

    private static AluOp ParseAluOp(string? alu) =>
        alu?.Trim().ToLowerInvariant() switch
        {
            "add" or "+" => AluOp.Add,
            "sub" or "-" => AluOp.Sub,
            "and" or "&" => AluOp.And,
            "or" or "|" => AluOp.Or,
            "xor" or "^" => AluOp.Xor,
            "eq" or "==" => AluOp.Eq,
            "ne" or "!=" => AluOp.Ne,
            "lt" or "<" => AluOp.Lt,
            "gt" or ">" => AluOp.Gt,
            "le" or "<=" => AluOp.Le,
            "ge" or ">=" => AluOp.Ge,
            _ => throw new NotSupportedException($"Unsupported ALU op '{alu}'."),
        };

    public static string Disassemble(ReadOnlySpan<byte> bytecode)
    {
        var sb = new StringBuilder();
        int count = bytecode.Length / 8;
        for (int pc = 0; pc < count; pc++)
        {
            ReadOnlySpan<byte> ins = bytecode.Slice(pc * 8, 8);
            var op = (VmOpcode)ins[0];
            byte a = ins[1], b = ins[2], c = ins[3];
            int imm = BinaryPrimitives.ReadInt32LittleEndian(ins.Slice(4, 4));

            string desc = op switch
            {
                VmOpcode.WriteReg => c == 1
                    ? $"WRITE_REG i2c=0x{a:X2}, reg=0x{b:X2}, val=R{imm}"
                    : $"WRITE_REG i2c=0x{a:X2}, reg=0x{b:X2}, val=0x{imm & 0xFF:X2}",
                VmOpcode.ReadReg => $"READ_REG  R{a} <= i2c=0x{b:X2}, reg=0x{c:X2}",
                VmOpcode.DelayMs => c == 1 ? $"DELAY_MS  R{a} ms" : $"DELAY_MS  {imm} ms",
                VmOpcode.SetImm => $"SET_IMM   R{a} <= {imm} (0x{imm:X})",
                VmOpcode.Alu => (c & 0x80) != 0
                    ? $"ALU       R{a} <= R{b} {(AluOp)(c & 0x7F)} R{imm}"
                    : $"ALU       R{a} <= R{b} {(AluOp)(c & 0x7F)} 0x{imm:X}",
                VmOpcode.Jz => $"JZ        if R{a} == 0 -> PC {imm:D2}",
                VmOpcode.Jmp => $"JMP       -> PC {imm:D2}",
                VmOpcode.Emit => c == 1 ? $"EMIT      tag={a}, imm={imm}" : $"EMIT      tag={a}, R{b}",
                VmOpcode.Halt => a == 1 ? $"HALT      return R{b}" : $"HALT      return {imm}",
                _ => $"RAW       0x{(byte)op:X2} {a} {b} {c} {imm}",
            };

            sb.AppendLine($"  [{pc:D2}] {desc}");
        }
        return sb.ToString();
    }
}
