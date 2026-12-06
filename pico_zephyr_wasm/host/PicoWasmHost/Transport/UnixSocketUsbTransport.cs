using System.Net.Sockets;

namespace PicoWasmHost.Transport;

public sealed class UnixSocketUsbTransport(string unixSocketPath) : IPicoUsbTransport
{
    private Socket? _socket;
    private NetworkStream? _stream;

    public string TransportName => $"UnixSocketCDC ({unixSocketPath})";

    public async ValueTask ConnectAsync(CancellationToken ct = default)
    {
        DateTime deadline = DateTime.UtcNow.AddSeconds(20);
        Exception? lastError = null;

        while (DateTime.UtcNow < deadline)
        {
            if (File.Exists(unixSocketPath))
            {
                var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
                try
                {
                    await socket.ConnectAsync(new UnixDomainSocketEndPoint(unixSocketPath), ct);
                    _socket = socket;
                    _stream = new NetworkStream(socket, ownsSocket: true);
                    return;
                }
                catch (SocketException ex)
                {
                    lastError = ex;
                    socket.Dispose();
                }
            }
            await Task.Delay(120, ct);
        }

        throw new TimeoutException(
            $"Timed out waiting for rp2040js USB CDC socket at '{unixSocketPath}'.", lastError);
    }

    public async ValueTask WriteAsync(ReadOnlyMemory<byte> data, CancellationToken ct = default)
    {
        NetworkStream stream = _stream ?? throw new InvalidOperationException("Transport is not connected.");
        await stream.WriteAsync(data, ct);
        await stream.FlushAsync(ct);
    }

    public ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
    {
        NetworkStream stream = _stream ?? throw new InvalidOperationException("Transport is not connected.");
        return stream.ReadAsync(buffer, ct);
    }

    public async ValueTask DisposeAsync()
    {
        if (_stream is not null)
        {
            await _stream.DisposeAsync();
            _stream = null;
            _socket = null;
        }
        else
        {
            _socket?.Dispose();
            _socket = null;
        }
    }
}
