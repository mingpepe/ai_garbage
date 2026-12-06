namespace PicoWasmHost.Transport;

public interface IPicoUsbTransport : IAsyncDisposable
{
    string TransportName { get; }
    ValueTask ConnectAsync(CancellationToken ct = default);
    ValueTask WriteAsync(ReadOnlyMemory<byte> data, CancellationToken ct = default);
    ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default);
}
