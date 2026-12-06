MEMORY
{
    BOOT2 (rx)  : ORIGIN = 0x10000000, LENGTH = 0x00000100
    FLASH (rx)  : ORIGIN = 0x10000100, LENGTH = 0x001FFF00
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 0x00042000
}

ENTRY(Reset_Handler)

SECTIONS
{
    .boot2 :
    {
        KEEP(*(.boot2))
    } > BOOT2

    .vectors : ALIGN(256)
    {
        KEEP(*(.vectors))
    } > FLASH

    .text : ALIGN(4)
    {
        *(.text*)
        *(.rodata*)
        KEEP(*(.init))
        KEEP(*(.fini))
        . = ALIGN(4);
    } > FLASH

    .ARM.extab : ALIGN(4)
    {
        *(.ARM.extab* .gnu.linkonce.armextab.*)
    } > FLASH

    .ARM.exidx : ALIGN(4)
    {
        __exidx_start = .;
        *(.ARM.exidx* .gnu.linkonce.armexidx.*)
        __exidx_end = .;
    } > FLASH

    _sidata = LOADADDR(.data);

    .data : ALIGN(4)
    {
        _sdata = .;
        *(.data*)
        . = ALIGN(4);
        _edata = .;
    } > RAM AT > FLASH

    .bss (NOLOAD) : ALIGN(4)
    {
        _sbss = .;
        *(.bss*)
        *(COMMON)
        . = ALIGN(4);
        _ebss = .;
    } > RAM

    . = ALIGN(8);
    __HeapBase = .;
    _end = .;
    end = .;

    __StackTop = ORIGIN(RAM) + LENGTH(RAM);
    __StackLimit = __StackTop - 0x4000; /* Reserve 16 KiB MSP stack */

    ASSERT(__HeapBase + 0x18000 <= __StackLimit, "Insufficient SRAM for Wasm3 heap")
}
