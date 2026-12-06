using System.Runtime.InteropServices;

namespace PicoWasmHost.Transport;

/// <summary>
/// Direct Linux libusb-1.0 CDC-ACM Bulk Endpoint transport (VID 0x2FE3, PID 0x0100, EP 0x01 OUT / 0x82 IN).
/// </summary>
public sealed partial class LibUsbBulkTransport(
    ushort vendorId = 0x2FE3,
    ushort productId = 0x0100,
    byte bulkOutEp = 0x01,
    byte bulkInEp = 0x82,
    int dataInterface = 1,
    int controlInterface = 0) : IPicoUsbTransport
{
    private const int LibUsbSuccess = 0;
    private const int LibUsbErrorTimeout = -7;
    private const int BulkMps = 64;

    private nint _ctx;
    private nint _devHandle;
    private bool _claimedControl;
    private bool _claimedData;

    private readonly byte[] _rxStaging = new byte[512];
    private int _rxOffset;
    private int _rxCount;

    public string TransportName =>
        $"libusb-1.0 (VID=0x{vendorId:X4}, PID=0x{productId:X4}, OUT=0x{bulkOutEp:X2}, IN=0x{bulkInEp:X2})";

    public ValueTask ConnectAsync(CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();

        int rc = NativeLibUsb.Init(out _ctx);
        if (rc != LibUsbSuccess)
        {
            throw new IOException($"libusb_init failed with error {rc} ({GetErrorName(rc)}).");
        }

        _devHandle = NativeLibUsb.OpenDeviceWithVidPid(_ctx, vendorId, productId);
        if (_devHandle == nint.Zero)
        {
            CleanupHandles();
            throw new IOException(
                $"libusb device 0x{vendorId:X4}:0x{productId:X4} not found on host USB bus " +
                "(expected when running pure rp2040js emulation without physical USB hardware).");
        }

        _ = NativeLibUsb.SetAutoDetachKernelDriver(_devHandle, 1);

        if (NativeLibUsb.ClaimInterface(_devHandle, controlInterface) == LibUsbSuccess)
        {
            _claimedControl = true;
            // Assert CDC DTR | RTS (0x0003) via USB class control request (bmRequestType=0x21, bRequest=0x22)
            unsafe
            {
                _ = NativeLibUsb.ControlTransfer(_devHandle, 0x21, 0x22, 0x0003, (ushort)controlInterface, null, 0, 1000);
            }
        }

        rc = NativeLibUsb.ClaimInterface(_devHandle, dataInterface);
        if (rc != LibUsbSuccess)
        {
            CleanupHandles();
            throw new IOException($"libusb_claim_interface({dataInterface}) failed: {rc} ({GetErrorName(rc)}).");
        }
        _claimedData = true;

        return ValueTask.CompletedTask;
    }

    public async ValueTask WriteAsync(ReadOnlyMemory<byte> data, CancellationToken ct = default)
    {
        if (_devHandle == nint.Zero)
        {
            throw new InvalidOperationException("libusb device is not connected.");
        }

        byte[] copy = data.ToArray();
        await Task.Run(() =>
        {
            int offset = 0;
            unsafe
            {
                fixed (byte* basePtr = copy)
                {
                    while (offset < copy.Length)
                    {
                        ct.ThrowIfCancellationRequested();
                        int chunk = Math.Min(BulkMps, copy.Length - offset);
                        int rc = NativeLibUsb.BulkTransfer(
                            _devHandle,
                            bulkOutEp,
                            basePtr + offset,
                            chunk,
                            out int transferred,
                            2000);

                        if (rc != LibUsbSuccess)
                        {
                            throw new IOException($"libusb_bulk_transfer OUT failed: {rc} ({GetErrorName(rc)}).");
                        }
                        offset += transferred;
                    }
                }
            }
        }, ct);
    }

    public async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
    {
        if (_devHandle == nint.Zero)
        {
            throw new InvalidOperationException("libusb device is not connected.");
        }

        while (_rxCount == 0)
        {
            ct.ThrowIfCancellationRequested();
            int got = await Task.Run(() =>
            {
                unsafe
                {
                    fixed (byte* ptr = _rxStaging)
                    {
                        int rc = NativeLibUsb.BulkTransfer(
                            _devHandle,
                            bulkInEp,
                            ptr,
                            _rxStaging.Length,
                            out int transferred,
                            250);

                        if (rc == LibUsbErrorTimeout)
                        {
                            return 0;
                        }
                        if (rc != LibUsbSuccess)
                        {
                            throw new IOException($"libusb_bulk_transfer IN failed: {rc} ({GetErrorName(rc)}).");
                        }
                        return transferred;
                    }
                }
            }, ct);

            if (got > 0)
            {
                _rxOffset = 0;
                _rxCount = got;
            }
        }

        int toCopy = Math.Min(buffer.Length, _rxCount);
        _rxStaging.AsMemory(_rxOffset, toCopy).CopyTo(buffer);
        _rxOffset += toCopy;
        _rxCount -= toCopy;
        return toCopy;
    }

    private static string GetErrorName(int code)
    {
        nint ptr = NativeLibUsb.ErrorName(code);
        return ptr != nint.Zero ? Marshal.PtrToStringAnsi(ptr) ?? code.ToString() : code.ToString();
    }

    private void CleanupHandles()
    {
        if (_devHandle != nint.Zero)
        {
            if (_claimedData)
            {
                _ = NativeLibUsb.ReleaseInterface(_devHandle, dataInterface);
                _claimedData = false;
            }
            if (_claimedControl)
            {
                _ = NativeLibUsb.ReleaseInterface(_devHandle, controlInterface);
                _claimedControl = false;
            }
            NativeLibUsb.Close(_devHandle);
            _devHandle = nint.Zero;
        }
        if (_ctx != nint.Zero)
        {
            NativeLibUsb.Exit(_ctx);
            _ctx = nint.Zero;
        }
    }

    public ValueTask DisposeAsync()
    {
        CleanupHandles();
        return ValueTask.CompletedTask;
    }

    private static partial class NativeLibUsb
    {
        private const string LibName = "libusb-1.0.so.0";

        [LibraryImport(LibName, EntryPoint = "libusb_init")]
        internal static partial int Init(out nint ctx);

        [LibraryImport(LibName, EntryPoint = "libusb_exit")]
        internal static partial void Exit(nint ctx);

        [LibraryImport(LibName, EntryPoint = "libusb_open_device_with_vid_pid")]
        internal static partial nint OpenDeviceWithVidPid(nint ctx, ushort vendorId, ushort productId);

        [LibraryImport(LibName, EntryPoint = "libusb_close")]
        internal static partial void Close(nint devHandle);

        [LibraryImport(LibName, EntryPoint = "libusb_set_auto_detach_kernel_driver")]
        internal static partial int SetAutoDetachKernelDriver(nint devHandle, int enable);

        [LibraryImport(LibName, EntryPoint = "libusb_claim_interface")]
        internal static partial int ClaimInterface(nint devHandle, int interfaceNumber);

        [LibraryImport(LibName, EntryPoint = "libusb_release_interface")]
        internal static partial int ReleaseInterface(nint devHandle, int interfaceNumber);

        [LibraryImport(LibName, EntryPoint = "libusb_control_transfer")]
        internal static unsafe partial int ControlTransfer(
            nint devHandle,
            byte bmRequestType,
            byte bRequest,
            ushort wValue,
            ushort wIndex,
            byte* data,
            ushort wLength,
            uint timeout);

        [LibraryImport(LibName, EntryPoint = "libusb_bulk_transfer")]
        internal static unsafe partial int BulkTransfer(
            nint devHandle,
            byte endpoint,
            byte* data,
            int length,
            out int actualLength,
            uint timeout);

        [LibraryImport(LibName, EntryPoint = "libusb_error_name")]
        internal static partial nint ErrorName(int errcode);
    }
}
