using System.Buffers.Binary;
using System.Text;

namespace PicoWasmHost.Transport;

public readonly record struct WasmTraceEntry(ushort Pc, byte Tag, int Value);

public sealed record WasmExecutionResponse(
    int VmStatus,
    int ReturnValue,
    IReadOnlyList<WasmTraceEntry> Traces);

public sealed class PicoUsbCdcClient(IPicoUsbTransport transport) : IAsyncDisposable
{
    private const byte Magic0 = 0xA5;
    private const byte Magic1 = 0x5A;
    private const byte CmdPing = 0x01;
    private const byte CmdExecFlow = 0x02;
    private const byte RspPong = 0x81;
    private const byte RspExecFlow = 0x82;
    private const byte RspError = 0xFF;

    private byte _seq;

    public string TransportName => transport.TransportName;

    public ValueTask ConnectAsync(CancellationToken ct = default) => transport.ConnectAsync(ct);

    public async Task<string> PingAsync(CancellationToken ct = default)
    {
        byte seq = ++_seq;
        await SendFrameAsync(CmdPing, seq, ReadOnlyMemory<byte>.Empty, ct);
        (byte rspCmd, byte rspSeq, byte[] payload) = await ReceiveFrameAsync(ct);

        if (rspCmd != RspPong || rspSeq != seq)
        {
            throw new InvalidOperationException($"Unexpected PING response cmd=0x{rspCmd:X2} seq={rspSeq}.");
        }
        return Encoding.ASCII.GetString(payload);
    }

    public async Task<WasmExecutionResponse> ExecuteWorkflowAsync(ReadOnlyMemory<byte> bytecode, CancellationToken ct = default)
    {
        byte seq = ++_seq;
        await SendFrameAsync(CmdExecFlow, seq, bytecode, ct);
        (byte rspCmd, byte rspSeq, byte[] payload) = await ReceiveFrameAsync(ct);

        if (rspCmd == RspError)
        {
            byte code = payload.Length > 0 ? payload[0] : (byte)0;
            throw new InvalidOperationException($"Firmware returned protocol error 0x{code:X2}.");
        }

        if (rspCmd != RspExecFlow || rspSeq != seq || payload.Length < 10)
        {
            throw new InvalidOperationException($"Unexpected EXEC response cmd=0x{rspCmd:X2} len={payload.Length}.");
        }

        int vmStatus = BinaryPrimitives.ReadInt32LittleEndian(payload.AsSpan(0, 4));
        int retVal = BinaryPrimitives.ReadInt32LittleEndian(payload.AsSpan(4, 4));
        ushort count = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(8, 2));

        var traces = new List<WasmTraceEntry>(count);
        for (int i = 0; i < count && 10 + (i + 1) * 8 <= payload.Length; i++)
        {
            int off = 10 + i * 8;
            ushort pc = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(off, 2));
            byte tag = payload[off + 2];
            int val = BinaryPrimitives.ReadInt32LittleEndian(payload.AsSpan(off + 4, 4));
            traces.Add(new WasmTraceEntry(pc, tag, val));
        }

        return new WasmExecutionResponse(vmStatus, retVal, traces);
    }

    private async Task SendFrameAsync(byte cmd, byte seq, ReadOnlyMemory<byte> payload, CancellationToken ct)
    {
        byte[] frame = new byte[8 + payload.Length];
        frame[0] = Magic0;
        frame[1] = Magic1;
        frame[2] = cmd;
        frame[3] = seq;
        BinaryPrimitives.WriteUInt16LittleEndian(frame.AsSpan(4, 2), checked((ushort)payload.Length));
        payload.Span.CopyTo(frame.AsSpan(6));

        ushort crc = ComputeCrc16Ccitt(frame.AsSpan(2, 4 + payload.Length));
        BinaryPrimitives.WriteUInt16LittleEndian(frame.AsSpan(6 + payload.Length, 2), crc);

        await transport.WriteAsync(frame, ct);
    }

    private async Task ReadExactlyAsync(Memory<byte> target, CancellationToken ct)
    {
        int total = 0;
        while (total < target.Length)
        {
            int n = await transport.ReadAsync(target[total..], ct);
            if (n <= 0)
            {
                throw new EndOfStreamException("USB transport stream closed unexpectedly.");
            }
            total += n;
        }
    }

    private async Task<(byte Cmd, byte Seq, byte[] Payload)> ReceiveFrameAsync(CancellationToken ct)
    {
        byte[] one = new byte[1];
        int state = 0;
        while (state < 2)
        {
            await ReadExactlyAsync(one, ct);
            if (state == 0 && one[0] == Magic0)
            {
                state = 1;
            }
            else if (state == 1)
            {
                state = one[0] == Magic1 ? 2 : (one[0] == Magic0 ? 1 : 0);
            }
        }

        byte[] header = new byte[4];
        await ReadExactlyAsync(header, ct);
        byte cmd = header[0];
        byte seq = header[1];
        ushort len = BinaryPrimitives.ReadUInt16LittleEndian(header.AsSpan(2, 2));

        byte[] payload = new byte[len];
        if (len > 0)
        {
            await ReadExactlyAsync(payload, ct);
        }

        byte[] crcBuf = new byte[2];
        await ReadExactlyAsync(crcBuf, ct);
        ushort rxCrc = BinaryPrimitives.ReadUInt16LittleEndian(crcBuf);

        byte[] crcInput = new byte[4 + len];
        header.CopyTo(crcInput, 0);
        payload.CopyTo(crcInput, 4);
        ushort calcCrc = ComputeCrc16Ccitt(crcInput);

        if (rxCrc != calcCrc)
        {
            throw new InvalidDataException($"USB frame CRC16 mismatch: rx=0x{rxCrc:X4} calc=0x{calcCrc:X4}.");
        }

        return (cmd, seq, payload);
    }

    public static ushort ComputeCrc16Ccitt(ReadOnlySpan<byte> data)
    {
        ushort crc = 0xFFFF;
        foreach (byte b in data)
        {
            crc ^= (ushort)(b << 8);
            for (int bit = 0; bit < 8; bit++)
            {
                crc = (crc & 0x8000) != 0
                    ? (ushort)((crc << 1) ^ 0x1021)
                    : (ushort)(crc << 1);
            }
        }
        return crc;
    }

    public ValueTask DisposeAsync() => transport.DisposeAsync();
}
