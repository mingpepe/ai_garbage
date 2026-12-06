#include "rp2040_hw.h"

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#define REG32(addr) (*(volatile uint32_t *)(uintptr_t)(addr))

/* NVIC */
#define NVIC_ISER              REG32(0xE000E100U)
#define IRQ_TIMER_0            0U
#define IRQ_USBCTRL            5U
#define IRQ_I2C0               23U

/* RESETS */
#define RESETS_BASE            0x4000C000U
#define RESETS_RESET           REG32(RESETS_BASE + 0x00U)
#define RESETS_RESET_DONE      REG32(RESETS_BASE + 0x08U)
#define RESET_I2C0             (1U << 3)
#define RESET_IO_BANK0         (1U << 5)
#define RESET_PADS_BANK0       (1U << 8)
#define RESET_TIMER            (1U << 21)
#define RESET_UART0            (1U << 22)
#define RESET_USBCTRL          (1U << 24)

/* CLOCKS & PLL_SYS (125 MHz) */
#define CLOCKS_BASE            0x40008000U
#define CLK_SYS_CTRL           REG32(CLOCKS_BASE + 0x3CU)
#define CLK_SYS_DIV            REG32(CLOCKS_BASE + 0x40U)
#define CLK_PERI_CTRL          REG32(CLOCKS_BASE + 0x48U)

#define PLL_SYS_BASE           0x40028000U
#define PLL_SYS_CS             REG32(PLL_SYS_BASE + 0x00U)
#define PLL_SYS_PWR            REG32(PLL_SYS_BASE + 0x04U)
#define PLL_SYS_FBDIV_INT      REG32(PLL_SYS_BASE + 0x08U)
#define PLL_SYS_PRIM           REG32(PLL_SYS_BASE + 0x0CU)
#define RESET_PLL_SYS          (1U << 12)

/* IO_BANK0 */
#define IO_BANK0_BASE          0x40014000U
#define GPIO_CTRL(pin)         REG32(IO_BANK0_BASE + 0x04U + ((pin) * 8U))

/* PL011 UART0 */
#define UART0_BASE             0x40034000U
#define UART0_DR               REG32(UART0_BASE + 0x00U)
#define UART0_FR               REG32(UART0_BASE + 0x18U)
#define UART0_IBRD             REG32(UART0_BASE + 0x24U)
#define UART0_FBRD             REG32(UART0_BASE + 0x28U)
#define UART0_LCR_H            REG32(UART0_BASE + 0x2CU)
#define UART0_CR               REG32(UART0_BASE + 0x30U)

/* 1 MHz Hardware Timer */
#define TIMER_BASE             0x40054000U
#define TIMER_ALARM0           REG32(TIMER_BASE + 0x10U)
#define TIMER_TIMERAWL         REG32(TIMER_BASE + 0x28U)
#define TIMER_INTR             REG32(TIMER_BASE + 0x34U)
#define TIMER_INTE             REG32(TIMER_BASE + 0x38U)

/* Synopsys DesignWare I2C0 */
#define I2C0_BASE              0x40044000U
#define I2C0_CON               REG32(I2C0_BASE + 0x00U)
#define I2C0_TAR               REG32(I2C0_BASE + 0x04U)
#define I2C0_DATA_CMD          REG32(I2C0_BASE + 0x10U)
#define I2C0_SS_SCL_HCNT       REG32(I2C0_BASE + 0x14U)
#define I2C0_SS_SCL_LCNT       REG32(I2C0_BASE + 0x18U)
#define I2C0_INTR_STAT         REG32(I2C0_BASE + 0x2CU)
#define I2C0_INTR_MASK         REG32(I2C0_BASE + 0x30U)
#define I2C0_CLR_INTR          REG32(I2C0_BASE + 0x40U)
#define I2C0_CLR_TX_ABRT       REG32(I2C0_BASE + 0x54U)
#define I2C0_CLR_STOP_DET      REG32(I2C0_BASE + 0x60U)
#define I2C0_ENABLE            REG32(I2C0_BASE + 0x6CU)
#define I2C0_RXFLR             REG32(I2C0_BASE + 0x78U)
#define I2C0_RX_TL             REG32(I2C0_BASE + 0x38U)

#define I2C_CON_MASTER_MODE    (1U << 0)
#define I2C_CON_SPEED_STD      (1U << 1)
#define I2C_CON_RESTART_EN     (1U << 5)
#define I2C_CON_SLAVE_DISABLE  (1U << 6)

#define I2C_CMD_READ           (1U << 8)
#define I2C_CMD_STOP           (1U << 9)
#define I2C_CMD_RESTART        (1U << 10)

#define I2C_INTR_RX_FULL       (1U << 2)
#define I2C_INTR_TX_ABRT       (1U << 6)
#define I2C_INTR_STOP_DET      (1U << 9)

/* RP2040 USB Device Controller & DPRAM */
#define USB_DPRAM_BASE         0x50100000U
#define USB_DPRAM_BYTES        ((volatile uint8_t *)USB_DPRAM_BASE)
#define USB_EP_CTRL(ep, out)   REG32(USB_DPRAM_BASE + 0x08U + (((ep) - 1U) * 8U) + ((out) ? 4U : 0U))
#define USB_BUF_CTRL(ep, out)  REG32(USB_DPRAM_BASE + 0x80U + ((ep) * 8U) + ((out) ? 4U : 0U))

#define USB_REGS_BASE          0x50110000U
#define USB_ADDR_ENDP          REG32(USB_REGS_BASE + 0x00U)
#define USB_MAIN_CTRL          REG32(USB_REGS_BASE + 0x40U)
#define USB_SIE_CTRL           REG32(USB_REGS_BASE + 0x4CU)
#define USB_SIE_STATUS         REG32(USB_REGS_BASE + 0x50U)
#define USB_BUFF_STATUS        REG32(USB_REGS_BASE + 0x58U)
#define USB_MUXING             REG32(USB_REGS_BASE + 0x74U)
#define USB_PWR                REG32(USB_REGS_BASE + 0x78U)
#define USB_INTE               REG32(USB_REGS_BASE + 0x90U)
#define USB_INTS               REG32(USB_REGS_BASE + 0x98U)

#define USB_EP_ENABLE          (1U << 31)
#define USB_EP_IRQ_PER_BUFF    (1U << 29)
#define USB_EP_TYPE_BULK       (2U << 26)
#define USB_EP_TYPE_INTR       (3U << 26)

#define USB_BUF_FULL           (1U << 15)
#define USB_BUF_LAST           (1U << 14)
#define USB_BUF_DATA1          (1U << 13)
#define USB_BUF_AVAIL          (1U << 10)

#define SIE_CTRL_EP0_INT_1BUF  (1U << 29)
#define SIE_CTRL_PULLUP_EN     (1U << 16)
#define SIE_STATUS_BUS_RESET   (1U << 19)
#define SIE_STATUS_SETUP_REC   (1U << 17)

#define USB_INTR_SETUP_REQ     (1U << 16)
#define USB_INTR_BUS_RESET     (1U << 12)
#define USB_INTR_BUFF_STATUS   (1U << 4)

#define EP0_BUF_OFFSET         0x0100U
#define EP1_OUT_BUF_OFFSET     0x0180U
#define EP2_IN_BUF_OFFSET      0x0200U
#define EP3_IN_BUF_OFFSET      0x0240U

/* ---------------- UART0 & Platform Init ---------------- */

void bm_uart_putc(char c)
{
	if (c == '\n') {
		while (UART0_FR & (1U << 5)) {
		}
		UART0_DR = '\r';
	}
	while (UART0_FR & (1U << 5)) {
	}
	UART0_DR = (uint32_t)(uint8_t)c;
}

void bm_uart_puts(const char *s)
{
	while (*s) {
		bm_uart_putc(*s++);
	}
}

void bm_printf(const char *fmt, ...)
{
	char buf[256];
	va_list ap;
	va_start(ap, fmt);
	vsnprintf(buf, sizeof(buf), fmt, ap);
	va_end(ap);
	bm_uart_puts(buf);
}

static void i2c0_hw_init(void)
{
	GPIO_CTRL(4) = 3U; /* GP4 = I2C0 SDA */
	GPIO_CTRL(5) = 3U; /* GP5 = I2C0 SCL */

	I2C0_ENABLE = 0U;
	I2C0_INTR_MASK = 0U;
	(void)I2C0_CLR_INTR;

	/* Standard Mode 100 kHz at 125 MHz clk_sys: HCNT=550, LCNT=625 (8.0 us = 1000 cycles) */
	I2C0_SS_SCL_HCNT = 550U;
	I2C0_SS_SCL_LCNT = 625U;
	I2C0_RX_TL = 0U;
	I2C0_CON = I2C_CON_MASTER_MODE | I2C_CON_SPEED_STD | I2C_CON_RESTART_EN | I2C_CON_SLAVE_DISABLE;

	NVIC_ISER = (1U << IRQ_I2C0);
}

void bm_platform_init(void)
{
	const uint32_t mask = RESET_IO_BANK0 | RESET_PADS_BANK0 | RESET_PLL_SYS |
			      RESET_UART0 | RESET_I2C0 | RESET_TIMER | RESET_USBCTRL;
	RESETS_RESET &= ~mask;
	while ((RESETS_RESET_DONE & mask) != mask) {
	}

	/* Configure PLL_SYS: (12 MHz / 1 * 125) / (6 * 2) = 125 MHz */
	PLL_SYS_CS = 1U;
	PLL_SYS_FBDIV_INT = 125U;
	PLL_SYS_PRIM = (6U << 16) | (2U << 12);
	PLL_SYS_PWR = 0U;
	while (!(PLL_SYS_CS & (1U << 31))) {
	}

	/* Switch clk_sys to PLL_SYS (125 MHz) and enable clk_peri */
	CLK_SYS_DIV = 0x100U;
	CLK_SYS_CTRL = 1U;
	CLK_PERI_CTRL = (1U << 11);

	/* UART0 115200 8N1 on GP0/GP1 */
	GPIO_CTRL(0) = 2U;
	GPIO_CTRL(1) = 2U;
	UART0_IBRD = 67U;
	UART0_FBRD = 52U;
	UART0_LCR_H = (3U << 5) | (1U << 4);
	UART0_CR = (1U << 9) | (1U << 8) | (1U << 0);

	NVIC_ISER = (1U << IRQ_TIMER_0);
	i2c0_hw_init();
}

/* ---------------- 1 MHz Hardware Timer Delay ---------------- */

static volatile bool g_timer0_done;

void TIMER_IRQ_0_Handler(void)
{
	TIMER_INTR = 1U;
	g_timer0_done = true;
}

void bm_delay_ms(uint32_t ms)
{
	if (ms == 0U) {
		return;
	}
	g_timer0_done = false;
	TIMER_INTR = 1U;
	TIMER_INTE |= 1U;
	TIMER_ALARM0 = TIMER_TIMERAWL + (ms * 1000U);
	while (!g_timer0_done) {
		__asm volatile("wfi");
	}
	TIMER_INTE &= ~1U;
}

/* ---------------- Bare-metal DesignWare I2C0 Master ---------------- */

static volatile bool g_i2c_done;
static volatile bool g_i2c_aborted;
static volatile bool g_i2c_rx_ready;
static volatile uint8_t g_i2c_rx_byte;

void I2C0_IRQ_Handler(void)
{
	uint32_t stat = I2C0_INTR_STAT;

	if (stat & I2C_INTR_TX_ABRT) {
		(void)I2C0_CLR_TX_ABRT;
		I2C0_INTR_MASK = 0U;
		g_i2c_aborted = true;
		g_i2c_done = true;
		return;
	}

	if (stat & I2C_INTR_RX_FULL) {
		if (I2C0_RXFLR > 0U) {
			g_i2c_rx_byte = (uint8_t)(I2C0_DATA_CMD & 0xFFU);
			g_i2c_rx_ready = true;
		}
	}

	if (stat & I2C_INTR_STOP_DET) {
		(void)I2C0_CLR_STOP_DET;
		I2C0_INTR_MASK = 0U;
		g_i2c_done = true;
	}
}

int bm_i2c0_write_reg(uint8_t addr7, uint8_t reg, uint8_t val)
{
	I2C0_ENABLE = 0U;
	I2C0_INTR_MASK = 0U;
	(void)I2C0_CLR_INTR;
	I2C0_TAR = (uint32_t)(addr7 & 0x7FU);

	g_i2c_done = false;
	g_i2c_aborted = false;

	I2C0_ENABLE = 1U;
	I2C0_INTR_MASK = I2C_INTR_STOP_DET | I2C_INTR_TX_ABRT;

	I2C0_DATA_CMD = (uint32_t)reg;
	I2C0_DATA_CMD = (uint32_t)val | I2C_CMD_STOP;

	while (!g_i2c_done) {
		__asm volatile("wfi");
	}

	I2C0_ENABLE = 0U;
	return g_i2c_aborted ? -5 : 0;
}

int bm_i2c0_read_reg(uint8_t addr7, uint8_t reg, uint8_t *out_val)
{
	I2C0_ENABLE = 0U;
	I2C0_INTR_MASK = 0U;
	(void)I2C0_CLR_INTR;
	I2C0_TAR = (uint32_t)(addr7 & 0x7FU);

	g_i2c_done = false;
	g_i2c_aborted = false;
	g_i2c_rx_ready = false;

	I2C0_ENABLE = 1U;
	I2C0_INTR_MASK = I2C_INTR_RX_FULL | I2C_INTR_STOP_DET | I2C_INTR_TX_ABRT;

	I2C0_DATA_CMD = (uint32_t)reg;
	I2C0_DATA_CMD = I2C_CMD_READ | I2C_CMD_RESTART | I2C_CMD_STOP;

	while (!g_i2c_done) {
		__asm volatile("wfi");
	}

	if (!g_i2c_rx_ready && I2C0_RXFLR > 0U) {
		g_i2c_rx_byte = (uint8_t)(I2C0_DATA_CMD & 0xFFU);
		g_i2c_rx_ready = true;
	}

	I2C0_ENABLE = 0U;
	if (g_i2c_aborted || !g_i2c_rx_ready) {
		return -5;
	}

	*out_val = g_i2c_rx_byte;
	return 0;
}

/* ---------------- Bare-metal RP2040 USB CDC-ACM Device ---------------- */

static const uint8_t g_dev_desc[18] = {
	18, 0x01, 0x00, 0x02,
	0xEF, 0x02, 0x01, 64,
	0xE3, 0x2F, /* VID = 0x2FE3 */
	0x00, 0x01, /* PID = 0x0100 */
	0x00, 0x01, 0x01, 0x02, 0x00, 0x01
};

/* 75-byte Composite CDC-ACM Descriptor matching Zephyr EP layout (EP3 IN Int, EP1 OUT Bulk, EP2 IN Bulk) */
static const uint8_t g_cfg_desc[75] = {
	/* Configuration Descriptor (9B) */
	9, 0x02, 75, 0x00, 2, 1, 0, 0x80, 50,
	/* Interface Association Descriptor (8B) */
	8, 0x0B, 0, 2, 0x02, 0x02, 0x00, 0,
	/* Interface 0: CDC Control (9B) */
	9, 0x04, 0, 0, 1, 0x02, 0x02, 0x01, 0,
	/* CDC Header (5B) */
	5, 0x24, 0x00, 0x10, 0x01,
	/* CDC Call Management (5B) */
	5, 0x24, 0x01, 0x00, 0x01,
	/* CDC ACM (4B) */
	4, 0x24, 0x02, 0x02,
	/* CDC Union (5B) */
	5, 0x24, 0x06, 0, 1,
	/* Endpoint 0x83 Interrupt IN (7B) */
	7, 0x05, 0x83, 0x03, 16, 0x00, 16,
	/* Interface 1: CDC Data Class = 0x0A, 2 Bulk Endpoints (9B) */
	9, 0x04, 1, 0, 2, 0x0A, 0x00, 0x00, 0,
	/* Endpoint 0x01 Bulk OUT (7B) */
	7, 0x05, 0x01, 0x02, 64, 0x00, 0,
	/* Endpoint 0x82 Bulk IN (7B) */
	7, 0x05, 0x82, 0x02, 64, 0x00, 0
};

static uint8_t g_line_coding[7] = { 0x00, 0xC2, 0x01, 0x00, 0x00, 0x00, 0x08 }; /* 115200 8N1 */

static volatile uint8_t g_pending_dev_addr;
static volatile bool g_should_set_addr;
static volatile bool g_usb_configured;

static const uint8_t *g_ep0_in_ptr;
static volatile uint16_t g_ep0_in_rem;
static volatile uint8_t g_ep0_in_pid;
static volatile uint8_t g_ep1_out_pid;
static volatile uint8_t g_ep2_in_pid;
static volatile bool g_ep2_in_busy;

#define USB_RX_RING_MASK 0x1FFFU /* 8192-byte power-of-two ring */
static volatile uint8_t g_usb_rx_buf[USB_RX_RING_MASK + 1U];
static volatile uint32_t g_usb_rx_head;
static volatile uint32_t g_usb_rx_tail;

static void usb_arm_in(uint32_t ep, uint32_t dpram_off, const uint8_t *src, uint16_t len, uint8_t *pid_io)
{
	for (uint16_t i = 0; i < len; i++) {
		USB_DPRAM_BYTES[dpram_off + i] = src[i];
	}
	uint32_t val = (uint32_t)len | USB_BUF_FULL | USB_BUF_LAST |
		       ((*pid_io) ? USB_BUF_DATA1 : 0U);
	*pid_io ^= 1U;
	USB_BUF_CTRL(ep, 0) = val;
	__asm volatile("nop\nnop\nnop");
	USB_BUF_CTRL(ep, 0) = val | USB_BUF_AVAIL;
}

static void usb_arm_out(uint32_t ep, uint16_t max_len, uint8_t *pid_io)
{
	uint32_t val = (uint32_t)max_len | USB_BUF_LAST |
		       ((*pid_io) ? USB_BUF_DATA1 : 0U);
	*pid_io ^= 1U;
	USB_BUF_CTRL(ep, 1) = val;
	__asm volatile("nop\nnop\nnop");
	USB_BUF_CTRL(ep, 1) = val | USB_BUF_AVAIL;
}

static void ep0_send_next_chunk(void)
{
	uint16_t chunk = g_ep0_in_rem > 64U ? 64U : g_ep0_in_rem;
	uint8_t pid = g_ep0_in_pid;
	usb_arm_in(0U, EP0_BUF_OFFSET, g_ep0_in_ptr, chunk, &pid);
	g_ep0_in_pid = pid;
	g_ep0_in_ptr += chunk;
	g_ep0_in_rem = (uint16_t)(g_ep0_in_rem - chunk);
}

static void ep0_start_in_transfer(const uint8_t *data, uint16_t len)
{
	g_ep0_in_ptr = data;
	g_ep0_in_rem = len;
	g_ep0_in_pid = 1U;
	ep0_send_next_chunk();

	/* Arm EP0 OUT for host status stage if len > 0 */
	if (len > 0U) {
		uint8_t out_pid = 1U;
		usb_arm_out(0U, 64U, &out_pid);
	}
}

static void usb_handle_setup_packet(void)
{
	uint8_t bmRequestType = USB_DPRAM_BYTES[0];
	uint8_t bRequest      = USB_DPRAM_BYTES[1];
	uint16_t wValue       = (uint16_t)USB_DPRAM_BYTES[2] | ((uint16_t)USB_DPRAM_BYTES[3] << 8);
	uint16_t wLength      = (uint16_t)USB_DPRAM_BYTES[6] | ((uint16_t)USB_DPRAM_BYTES[7] << 8);

	/* Cancel any stale EP0 buffer control */
	USB_BUF_CTRL(0U, 0) = 0U;
	USB_BUF_CTRL(0U, 1) = 0U;
	g_ep0_in_rem = 0U;

	/* Standard Requests */
	if ((bmRequestType & 0x60U) == 0x00U) {
		if (bRequest == 0x05U) { /* SET_ADDRESS */
			g_pending_dev_addr = (uint8_t)(wValue & 0x7FU);
			g_should_set_addr = true;
			ep0_start_in_transfer(NULL, 0U);
			return;
		}
		if (bRequest == 0x06U) { /* GET_DESCRIPTOR */
			uint8_t desc_type = (uint8_t)(wValue >> 8);
			if (desc_type == 0x01U) {
				uint16_t send_len = wLength < sizeof(g_dev_desc) ? wLength : sizeof(g_dev_desc);
				ep0_start_in_transfer(g_dev_desc, send_len);
				return;
			}
			if (desc_type == 0x02U) {
				uint16_t send_len = wLength < sizeof(g_cfg_desc) ? wLength : sizeof(g_cfg_desc);
				ep0_start_in_transfer(g_cfg_desc, send_len);
				return;
			}
		}
		if (bRequest == 0x09U) { /* SET_CONFIGURATION */
			g_ep1_out_pid = 0U;
			g_ep2_in_pid = 0U;
			g_ep2_in_busy = false;

			USB_EP_CTRL(1U, 1) = USB_EP_ENABLE | USB_EP_IRQ_PER_BUFF | USB_EP_TYPE_BULK | EP1_OUT_BUF_OFFSET;
			USB_EP_CTRL(2U, 0) = USB_EP_ENABLE | USB_EP_IRQ_PER_BUFF | USB_EP_TYPE_BULK | EP2_IN_BUF_OFFSET;
			USB_EP_CTRL(3U, 0) = USB_EP_ENABLE | USB_EP_IRQ_PER_BUFF | USB_EP_TYPE_INTR | EP3_IN_BUF_OFFSET;

			uint8_t pid1 = g_ep1_out_pid;
			usb_arm_out(1U, 64U, &pid1);
			g_ep1_out_pid = pid1;

			g_usb_configured = true;
			ep0_start_in_transfer(NULL, 0U);
			return;
		}
	}

	/* CDC Class Requests */
	if ((bmRequestType & 0x60U) == 0x20U) {
		if (bRequest == 0x22U) { /* SET_CONTROL_LINE_STATE */
			ep0_start_in_transfer(NULL, 0U);
			return;
		}
		if (bRequest == 0x20U) { /* SET_LINE_CODING */
			uint8_t out_pid = 1U;
			usb_arm_out(0U, 64U, &out_pid);
			ep0_start_in_transfer(NULL, 0U);
			return;
		}
		if (bRequest == 0x21U) { /* GET_LINE_CODING */
			uint16_t send_len = wLength < sizeof(g_line_coding) ? wLength : sizeof(g_line_coding);
			ep0_start_in_transfer(g_line_coding, send_len);
			return;
		}
	}

	ep0_start_in_transfer(NULL, 0U);
}

void USBCTRL_IRQ_Handler(void)
{
	uint32_t ints = USB_INTS;

	if (ints & USB_INTR_BUS_RESET) {
		USB_SIE_STATUS = SIE_STATUS_BUS_RESET;
		USB_ADDR_ENDP = 0U;
		g_usb_configured = false;
		g_ep2_in_busy = false;
		g_ep0_in_rem = 0U;
	}

	if (ints & USB_INTR_BUFF_STATUS) {
		uint32_t bstat = USB_BUFF_STATUS;
		USB_BUFF_STATUS = bstat;

		/* Bit 0: EP0 IN completed */
		if (bstat & (1U << 0)) {
			if (g_should_set_addr) {
				USB_ADDR_ENDP = g_pending_dev_addr;
				g_should_set_addr = false;
			} else if (g_ep0_in_rem > 0U) {
				ep0_send_next_chunk();
			}
		}

		/* Bit 3: EP1 OUT (Bulk Data RX from Host) */
		if (bstat & (1U << 3)) {
			uint16_t rx_len = (uint16_t)(USB_BUF_CTRL(1U, 1) & 0x3FFU);
			for (uint16_t i = 0; i < rx_len; i++) {
				uint32_t next_head = (g_usb_rx_head + 1U) & USB_RX_RING_MASK;
				if (next_head != g_usb_rx_tail) {
					g_usb_rx_buf[g_usb_rx_head] = USB_DPRAM_BYTES[EP1_OUT_BUF_OFFSET + i];
					g_usb_rx_head = next_head;
				}
			}
			uint8_t pid1 = g_ep1_out_pid;
			usb_arm_out(1U, 64U, &pid1);
			g_ep1_out_pid = pid1;
		}

		/* Bit 4: EP2 IN (Bulk Data TX to Host completed) */
		if (bstat & (1U << 4)) {
			g_ep2_in_busy = false;
		}
	}

	if (ints & USB_INTR_SETUP_REQ) {
		USB_SIE_STATUS = SIE_STATUS_SETUP_REC;
		usb_handle_setup_packet();
	}
}

void bm_usb_cdc_init(void)
{
	memset((void *)USB_DPRAM_BASE, 0, 4096U);
	g_usb_rx_head = 0U;
	g_usb_rx_tail = 0U;
	g_usb_configured = false;
	g_ep2_in_busy = false;

	USB_MUXING = (1U << 3) | (1U << 0); /* SOFTCON | TO_PHY */
	USB_PWR = (1U << 3) | (1U << 2);    /* VBUS_DETECT | VBUS_DETECT_OVERRIDE_EN */
	USB_MAIN_CTRL = 1U;                 /* CONTROLLER_EN (Device mode) */
	USB_SIE_CTRL = SIE_CTRL_EP0_INT_1BUF;
	USB_INTE = USB_INTR_BUS_RESET | USB_INTR_SETUP_REQ | USB_INTR_BUFF_STATUS;
	NVIC_ISER = (1U << IRQ_USBCTRL);
	USB_SIE_CTRL = SIE_CTRL_EP0_INT_1BUF | SIE_CTRL_PULLUP_EN;
}

bool bm_usb_cdc_is_configured(void)
{
	return g_usb_configured;
}

bool bm_usb_cdc_read_byte(uint8_t *out_byte)
{
	if (g_usb_rx_tail == g_usb_rx_head) {
		return false;
	}
	*out_byte = g_usb_rx_buf[g_usb_rx_tail];
	g_usb_rx_tail = (g_usb_rx_tail + 1U) & USB_RX_RING_MASK;
	return true;
}

void bm_usb_cdc_write(const uint8_t *data, size_t len)
{
	size_t off = 0;
	while (off < len) {
		if (!g_usb_configured) {
			return;
		}
		while (g_ep2_in_busy) {
			__asm volatile("wfi");
		}
		/* Send up to 63 bytes per packet to avoid needing trailing ZLP on exact 64B boundary */
		uint16_t chunk = (len - off) > 63U ? 63U : (uint16_t)(len - off);
		g_ep2_in_busy = true;
		uint8_t pid2 = g_ep2_in_pid;
		usb_arm_in(2U, EP2_IN_BUF_OFFSET, data + off, chunk, &pid2);
		g_ep2_in_pid = pid2;
		off += chunk;
	}
}
