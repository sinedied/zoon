/* crt0.S — start-up of the device bench (driver.c) in the GNU Blackfin simulator: set the stack, turn the cycle
 * counter on (SYSCFG.CCEN: CYCLES only counts while it is set), run main, exit through the simulator's system call. */

	.section .text.start, "ax"
	.global __start
	.type __start, STT_FUNC
__start:
	SP.L = __stack_top;
	SP.H = __stack_top;
	FP = 0;
	R0 = SYSCFG;
	BITSET (R0, 1);
	SYSCFG = R0;
	CSYNC;
	CALL _main;
	CALL _bench_exit;
1:	JUMP.S 1b;
	.size __start, . - __start
