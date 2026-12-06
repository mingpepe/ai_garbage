using System.Globalization;
using System.Net.Http.Json;
using System.Text.Json;
using PicoWasmHost.Compiler;
using PicoWasmHost.Models;
using PicoWasmHost.Transport;

static string GetOption(string[] args, string flag, string envVar, string fallback)
{
    for (int i = 0; i < args.Length - 1; i++)
    {
        if (string.Equals(args[i], flag, StringComparison.Ordinal))
        {
            return args[i + 1];
        }
    }
    return Environment.GetEnvironmentVariable(envVar) ?? fallback;
}

static ushort ParseHexOrUshort(string text)
{
    text = text.Trim();
    return text.StartsWith("0x", StringComparison.OrdinalIgnoreCase)
        ? ushort.Parse(text.AsSpan(2), NumberStyles.HexNumber, CultureInfo.InvariantCulture)
        : ushort.Parse(text, CultureInfo.InvariantCulture);
}

static string ResolveDefaultWorkflowPath()
{
    string[] candidates =
    [
        Path.Combine(AppContext.BaseDirectory, "workflows", "demo_sensor_flow.json"),
        Path.Combine(Directory.GetCurrentDirectory(), "workflows", "demo_sensor_flow.json"),
        Path.Combine(Directory.GetCurrentDirectory(), "host", "PicoWasmHost", "workflows", "demo_sensor_flow.json"),
    ];

    foreach (string path in candidates)
    {
        if (File.Exists(path))
        {
            return path;
        }
    }
    return candidates[1];
}

string workflowPath = GetOption(args, "--workflow", "PICO_WORKFLOW_PATH", ResolveDefaultWorkflowPath());
string transportMode = GetOption(args, "--transport", "PICO_USB_TRANSPORT", "socket").Trim().ToLowerInvariant();
string usbSocketPath = GetOption(args, "--usb-sock", "PICO_USB_SOCK", "/tmp/pico_usb_cdc.sock");
ushort usbVid = ParseHexOrUshort(GetOption(args, "--usb-vid", "PICO_USB_VID", "0x2FE3"));
ushort usbPid = ParseHexOrUshort(GetOption(args, "--usb-pid", "PICO_USB_PID", "0x0100"));
string webAnalyzerUrl = GetOption(args, "--web-url", "PICO_WEB_URL", "http://127.0.0.1:8080");

if (!File.Exists(workflowPath))
{
    Console.Error.WriteLine($"[error] Workflow file not found: {workflowPath}");
    return 1;
}

string jsonText = await File.ReadAllTextAsync(workflowPath);
WorkflowDocument workflow = JsonSerializer.Deserialize<WorkflowDocument>(jsonText)
    ?? throw new InvalidDataException("Failed to parse workflow JSON.");

var compiler = new WorkflowBytecodeCompiler();
byte[] bytecode = compiler.Compile(workflow);

IPicoUsbTransport transport = transportMode switch
{
    "socket" or "unix" => new UnixSocketUsbTransport(usbSocketPath),
    "libusb" => new LibUsbBulkTransport(usbVid, usbPid),
    _ => throw new ArgumentException($"Unsupported --transport '{transportMode}'. Expected 'socket' or 'libusb'."),
};

Console.WriteLine($"=== .NET Host -> RP2040 Wasm3 Controller ===");
Console.WriteLine($"Transport: {transport.TransportName}");
Console.WriteLine($"Workflow : {workflow.Name} ({workflowPath})");
Console.WriteLine($"Compiled : {bytecode.Length} bytes ({bytecode.Length / 8} x 8-byte VM instructions)");
Console.WriteLine("Bytecode Disassembly:");
Console.Write(WorkflowBytecodeCompiler.Disassemble(bytecode));
Console.WriteLine();

using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(25));

await using var usbClient = new PicoUsbCdcClient(transport);
await usbClient.ConnectAsync(cts.Token);
Console.WriteLine($"[usb] Connected via {usbClient.TransportName}");

string banner = await usbClient.PingAsync(cts.Token);
Console.WriteLine($"[usb] PING -> PONG: {banner}");

Console.WriteLine("[usb] Sending compiled workflow instruction array to Wasm3...");
WasmExecutionResponse result = await usbClient.ExecuteWorkflowAsync(bytecode, cts.Token);

Console.WriteLine();
Console.WriteLine($"=== Wasm3 Execution Result ===");
Console.WriteLine($"VM Status    : {result.VmStatus}");
Console.WriteLine($"Return Value : {result.ReturnValue} (0x{result.ReturnValue:X2})");
Console.WriteLine($"Trace Events : {result.Traces.Count}");
foreach (WasmTraceEntry ev in result.Traces)
{
    Console.WriteLine($"  - PC={ev.Pc:D2} | Tag={ev.Tag} | Value={ev.Value} (0x{ev.Value:X2})");
}

if (transportMode is "socket" or "unix")
{
    try
    {
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(3) };
        JsonElement state = await http.GetFromJsonAsync<JsonElement>($"{webAnalyzerUrl.TrimEnd('/')}/api/state", cts.Token);
        if (state.TryGetProperty("transactions", out JsonElement txs) && txs.ValueKind == JsonValueKind.Array)
        {
            Console.WriteLine();
            Console.WriteLine($"=== Captured I2C0 Bus Transactions ({txs.GetArrayLength()} total) ===");
            foreach (JsonElement tx in txs.EnumerateArray())
            {
                int id = tx.GetProperty("id").GetInt32();
                double startUs = tx.GetProperty("startNs").GetDouble() / 1000.0;
                double durUs = (tx.GetProperty("endNs").GetDouble() - tx.GetProperty("startNs").GetDouble()) / 1000.0;
                string summary = tx.GetProperty("summary").GetString() ?? "";
                Console.WriteLine($"  #{id:D2} @{startUs,9:F2} us ({durUs,6:F2} us) | {summary}");
            }
        }
        Console.WriteLine($"Logic Analyzer UI : {webAnalyzerUrl}");
    }
    catch (Exception ex)
    {
        Console.WriteLine($"[info] Web UI query skipped ({ex.Message}).");
    }
}

return result.VmStatus == 0 ? 0 : 2;
