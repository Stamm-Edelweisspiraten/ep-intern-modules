<script lang="ts">
	import { cn } from '$lib/utils';

	let {
		value,
		min,
		max,
		label,
		class: className = '',
		onresize,
		oncommit,
		onreset
	}: {
		/** aktuelle Breite der Spalte links von der Leiste (px) */
		value: number;
		min: number;
		max: number;
		label: string;
		class?: string;
		onresize: (width: number) => void;
		/** Ziehen/Taste beendet → speichern */
		oncommit: () => void;
		/** Doppelklick → Standardbreite */
		onreset: () => void;
	} = $props();

	const clamp = (v: number) => Math.round(Math.min(Math.max(v, min), Math.max(min, max)));
	let drag: { x: number; start: number } | null = null;

	function down(e: PointerEvent) {
		if (e.button !== 0) return;
		e.preventDefault();
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		drag = { x: e.clientX, start: value };
	}
	function move(e: PointerEvent) {
		if (drag) onresize(clamp(drag.start + e.clientX - drag.x));
	}
	function up() {
		if (!drag) return;
		drag = null;
		oncommit();
	}
	function key(e: KeyboardEvent) {
		const step = e.shiftKey ? 64 : 16;
		const next =
			e.key === 'ArrowLeft'
				? value - step
				: e.key === 'ArrowRight'
					? value + step
					: e.key === 'Home'
						? min
						: e.key === 'End'
							? max
							: null;
		if (next === null) return;
		e.preventDefault();
		onresize(clamp(next));
		oncommit();
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
	role="separator"
	aria-orientation="vertical"
	aria-label={label}
	aria-valuenow={value}
	aria-valuemin={min}
	aria-valuemax={max}
	tabindex="0"
	title={`${label} – ziehen, Doppelklick setzt zurück`}
	class={cn(
		'group/resize focus-ring relative z-10 -mx-1 w-2 shrink-0 cursor-col-resize touch-none select-none',
		className
	)}
	onpointerdown={down}
	onpointermove={move}
	onpointerup={up}
	onpointercancel={up}
	ondblclick={() => {
		onreset();
		oncommit();
	}}
	onkeydown={key}
>
	<span
		class="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border transition-colors group-hover/resize:w-0.5 group-hover/resize:bg-primary group-active/resize:bg-primary"
		aria-hidden="true"
	></span>
</div>
