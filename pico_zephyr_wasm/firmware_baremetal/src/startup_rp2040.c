#include <errno.h>
#include <stddef.h>
#include <stdint.h>
#include <sys/stat.h>
#include "rp2040_hw.h"

extern uint32_t _sidata;
extern uint32_t _sdata;
extern uint32_t _edata;
extern uint32_t _sbss;
extern uint32_t _ebss;
extern uint8_t __HeapBase;
extern uint8_t __StackLimit;
extern uint32_t __StackTop;

extern int main(void);

void Default_Handler(void)
{
	while (1) {
		__asm volatile("wfi");
	}
}

void HardFault_Handler(void)
{
	bm_uart_puts("\n[bm-fatal] HardFault!\n");
	while (1) {
		__asm volatile("bkpt #0");
	}
}

void TIMER_IRQ_0_Handler(void);
void USBCTRL_IRQ_Handler(void);
void I2C0_IRQ_Handler(void);

void Reset_Handler(void)
{
	/* Point Cortex-M0+ VTOR to vector table in XIP Flash */
	*(volatile uint32_t *)0xE000ED08U = 0x10000100U;

	uint32_t *src = &_sidata;
	uint32_t *dst = &_sdata;
	while (dst < &_edata) {
		*dst++ = *src++;
	}

	dst = &_sbss;
	while (dst < &_ebss) {
		*dst++ = 0U;
	}

	__asm volatile("cpsie i" ::: "memory");
	(void)main();

	while (1) {
		__asm volatile("wfi");
	}
}

__attribute__((section(".vectors"), used))
void (*const g_vector_table[48])(void) = {
	(void (*)(void))(&__StackTop), /* Initial MSP */
	Reset_Handler,                 /* Reset */
	Default_Handler,               /* NMI */
	HardFault_Handler,             /* HardFault */
	0, 0, 0, 0, 0, 0, 0,
	Default_Handler,               /* SVCall */
	0, 0,
	Default_Handler,               /* PendSV */
	Default_Handler,               /* SysTick */
	/* RP2040 External IRQs 0..31 */
	TIMER_IRQ_0_Handler,           /* IRQ 0: TIMER_IRQ_0 */
	Default_Handler,               /* IRQ 1 */
	Default_Handler,               /* IRQ 2 */
	Default_Handler,               /* IRQ 3 */
	Default_Handler,               /* IRQ 4 */
	USBCTRL_IRQ_Handler,           /* IRQ 5: USBCTRL_IRQ */
	Default_Handler,               /* IRQ 6 */
	Default_Handler,               /* IRQ 7 */
	Default_Handler,               /* IRQ 8 */
	Default_Handler,               /* IRQ 9 */
	Default_Handler,               /* IRQ 10 */
	Default_Handler,               /* IRQ 11 */
	Default_Handler,               /* IRQ 12 */
	Default_Handler,               /* IRQ 13 */
	Default_Handler,               /* IRQ 14 */
	Default_Handler,               /* IRQ 15 */
	Default_Handler,               /* IRQ 16 */
	Default_Handler,               /* IRQ 17 */
	Default_Handler,               /* IRQ 18 */
	Default_Handler,               /* IRQ 19 */
	Default_Handler,               /* IRQ 20 */
	Default_Handler,               /* IRQ 21 */
	Default_Handler,               /* IRQ 22 */
	I2C0_IRQ_Handler,              /* IRQ 23: I2C0_IRQ */
	Default_Handler,               /* IRQ 24 */
	Default_Handler,               /* IRQ 25 */
};

/* Minimal newlib syscall layer for Wasm3 malloc/free and printf */
static uint8_t *g_heap_brk = &__HeapBase;

void *_sbrk(ptrdiff_t incr)
{
	uint8_t *prev = g_heap_brk;
	if (g_heap_brk + incr > &__StackLimit || g_heap_brk + incr < &__HeapBase) {
		errno = ENOMEM;
		return (void *)-1;
	}
	g_heap_brk += incr;
	return prev;
}

int _write(int fd, const char *buf, int len)
{
	(void)fd;
	for (int i = 0; i < len; i++) {
		bm_uart_putc(buf[i]);
	}
	return len;
}

int _read(int fd, char *buf, int len)
{
	(void)fd;
	(void)buf;
	(void)len;
	return 0;
}

int _close(int fd)
{
	(void)fd;
	return -1;
}

int _fstat(int fd, struct stat *st)
{
	(void)fd;
	st->st_mode = S_IFCHR;
	return 0;
}

int _isatty(int fd)
{
	(void)fd;
	return 1;
}

int _lseek(int fd, int ptr, int dir)
{
	(void)fd;
	(void)ptr;
	(void)dir;
	return 0;
}

void _exit(int status)
{
	(void)status;
	while (1) {
		__asm volatile("wfi");
	}
}

int _kill(int pid, int sig)
{
	(void)pid;
	(void)sig;
	errno = EINVAL;
	return -1;
}

int _getpid(void)
{
	return 1;
}
