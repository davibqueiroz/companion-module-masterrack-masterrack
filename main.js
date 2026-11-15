const { InstanceBase, InstanceStatus, runEntrypoint, combineRgb } = require('@companion-module/base')
const http = require('http')

// Bitfocus Companion module for Master Rack (live VST3 plugin host).
// Talks to the program over HTTP (Master Rack > ControlServer): GET /api/state, polled, feeds the
// variables and feedbacks; POST /api/command { action, ...options } runs an action.

const NUM_KNOBS = 6
const NUM_USER_KEYS = 16
const WHITE = combineRgb(255, 255, 255)
const BLACK = combineRgb(0, 0, 0)

const STATE_CHOICES = [
	{ id: 'toggle', label: 'Toggle' },
	{ id: 'on', label: 'On' },
	{ id: 'off', label: 'Off' },
]

const PAGE_CHOICES = [
	{ id: 'page1', label: 'PAGE 1' },
	{ id: 'page2', label: 'PAGE 2' },
	{ id: 'rack', label: 'STRIP' },
	{ id: 'show', label: 'SHOW' },
	{ id: 'routing', label: 'ROUTING' },
	{ id: 'setup', label: 'SETTINGS' },
	{ id: 'cpu', label: 'CPU monitor' },
]

const RACK_OPTION = {
	type: 'textinput',
	id: 'rack',
	label: 'Rack (number, G1-G8, name, or "selected")',
	default: 'selected',
	useVariables: true,
	tooltip: 'A number (1 = first rack), G1..G8 for a group, a rack name (or the start of it), or "selected". Variables can be used, e.g. a console\'s selected channel.',
}

function hexToRgb(hex) {
	const m = /^#?([0-9a-f]{6})$/i.exec(hex || '')
	if (!m) return null
	const n = parseInt(m[1], 16)
	return combineRgb((n >> 16) & 255, (n >> 8) & 255, n & 255)
}

// Black or white text, whichever reads better on the rack's colour.
function contrastText(hex) {
	const m = /^#?([0-9a-f]{6})$/i.exec(hex || '')
	if (!m) return WHITE
	const n = parseInt(m[1], 16)
	const luma = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)
	return luma > 150 ? BLACK : WHITE
}

class MasterRackInstance extends InstanceBase {
	constructor(internal) {
		super(internal)
		this.state = null
		this.connected = false
		this.rackCount = -1
		this.pollTimer = null
		this.polling = false
	}

	// ─── Lifecycle ───────────────────────────────────────────────────────────
	async init(config) {
		this.config = config
		this.updateStatus(InstanceStatus.Connecting, 'Connecting...')
		this.initActions()
		this.initFeedbacks()
		this.initVariables(0)
		this.initPresets(16)
		this.startPolling()
	}

	async destroy() {
		this.stopPolling()
	}

	async configUpdated(config) {
		this.config = config
		this.stopPolling()
		this.startPolling()
	}

	getConfigFields() {
		return [
			{
				type: 'textinput',
				id: 'host',
				label: 'IP of the computer running Master Rack',
				default: '127.0.0.1',
				width: 8,
				tooltip: 'Use 127.0.0.1 if Companion runs on the same computer as Master Rack',
			},
			{
				type: 'number',
				id: 'port',
				label: 'Port',
				default: 9898,
				width: 4,
				min: 1,
				max: 65535,
			},
		]
	}

	// ─── HTTP ────────────────────────────────────────────────────────────────
	request(method, path, body) {
		return new Promise((resolve) => {
			const data = body ? JSON.stringify(body) : null
			const req = http.request(
				{
					hostname: this.config.host || '127.0.0.1',
					port: this.config.port || 9898,
					path,
					method,
					headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
					timeout: 1500,
				},
				(res) => {
					let text = ''
					res.setEncoding('utf8')
					res.on('data', (chunk) => (text += chunk))
					res.on('end', () => {
						try {
							resolve(JSON.parse(text))
						} catch (e) {
							resolve(null)
						}
					})
				}
			)
			req.on('error', () => resolve(null))
			req.on('timeout', () => {
				req.destroy()
				resolve(null)
			})
			if (data) req.write(data)
			req.end()
		})
	}

	async send(action, options = {}) {
		const result = await this.request('POST', '/api/command', { action, ...options })
		if (result && result.ok === false) this.log('warn', `${action}: ${result.error}`)
		this.poll() // buttons and knobs show the result right away
		return result
	}

	// ─── Polling ─────────────────────────────────────────────────────────────
	startPolling() {
		this.pollTimer = setInterval(() => this.poll(), 250)
		this.poll()
	}

	stopPolling() {
		if (this.pollTimer) clearInterval(this.pollTimer)
		this.pollTimer = null
	}

	async poll() {
		if (this.polling) return
		this.polling = true

		try {
			const state = await this.request('GET', '/api/state')

			if (!state || !Array.isArray(state.racks)) {
				if (this.connected || this.state === null) {
					this.connected = false
					this.updateStatus(InstanceStatus.ConnectionFailure, 'Master Rack not found')
					this.setVariableValues({ connection: 'disconnected' })
					this.checkFeedbacks('connected')
				}
				return
			}

			if (!this.connected) this.updateStatus(InstanceStatus.Ok)
			this.connected = true
			this.state = state

			if (state.racks.length !== this.rackCount) {
				this.rackCount = state.racks.length
				this.initVariables(this.rackCount)
				this.initPresets(Math.max(16, this.rackCount))
			}

			this.updateVariables()
			this.checkFeedbacks()
		} catch (err) {
			this.log('error', 'poll: ' + (err.stack || err.message))
		} finally {
			this.polling = false
		}
	}

	// ─── Helpers ─────────────────────────────────────────────────────────────
	// The same rules as Master Rack: number, G1..G8, name (exact, start, part), "selected".
	findRack(text) {
		const s = this.state
		if (!s) return null
		const t = String(text ?? '').trim()
		const all = [...s.racks, ...s.groups]

		if (t === '' || t.toLowerCase() === 'selected') return all.find((r) => r.id === s.selected.id) || null
		if (/^\d+$/.test(t)) return s.racks[parseInt(t, 10) - 1] || null
		if (/^g\d$/i.test(t)) return s.groups[parseInt(t.slice(1), 10) - 1] || null

		const lower = t.toLowerCase()
		const named = all.filter((r) => r.name)
		return (
			named.find((r) => r.name.toLowerCase() === lower) ||
			named.find((r) => r.name.toLowerCase().startsWith(lower)) ||
			named.find((r) => r.name.toLowerCase().includes(lower)) ||
			null
		)
	}

	async rackOption(options, context) {
		return (await context.parseVariablesInString(String(options.rack ?? 'selected'))).trim()
	}

	knobOption() {
		return {
			type: 'dropdown',
			id: 'knob',
			label: 'Knob',
			default: 1,
			choices: Array.from({ length: NUM_KNOBS }, (_, i) => ({ id: i + 1, label: `Knob ${i + 1}` })),
		}
	}

	// ─── Actions ─────────────────────────────────────────────────────────────
	initActions() {
		const rackState = (action) => ({
			options: [RACK_OPTION, { type: 'dropdown', id: 'state', label: 'State', default: 'toggle', choices: STATE_CHOICES }],
			callback: async (event, context) => {
				await this.send(action, { rack: await this.rackOption(event.options, context), state: event.options.state })
			},
		})

		const gain = (action, adjust) => ({
			options: [
				RACK_OPTION,
				adjust
					? { type: 'number', id: 'delta', label: 'Change (dB)', default: 0.5, min: -24, max: 24, step: 0.1 }
					: { type: 'number', id: 'db', label: 'Gain (dB)', default: 0, min: -60, max: 24, step: 0.1 },
			],
			callback: async (event, context) => {
				const rack = await this.rackOption(event.options, context)
				await this.send(action, adjust ? { rack, delta: event.options.delta } : { rack, db: event.options.db })
			},
		})

		this.setActionDefinitions({
			// ── Selection ─────────────────────────────────────────────────────
			select_rack: {
				name: 'Rack: Select',
				description: 'Selects a rack by number, group (G1-G8) or name. With a variable (e.g. a console\'s selected channel) and a trigger, the rack follows the console.',
				options: [
					{ ...RACK_OPTION, default: '1' },
					{
						type: 'number',
						id: 'offset',
						label: 'Add to the number',
						default: 0,
						min: -64,
						max: 64,
						tooltip: 'Added to a rack number: use 1 when the variable counts from 0',
					},
					{ type: 'checkbox', id: 'show', label: 'Also show the STRIP page', default: false },
				],
				callback: async (event, context) => {
					await this.send('selectRack', {
						rack: await this.rackOption(event.options, context),
						offset: event.options.offset || 0,
						showRackPage: !!event.options.show,
					})
				},
			},
			next_rack: {
				name: 'Rack: Next',
				options: [{ type: 'checkbox', id: 'wrap', label: 'Wrap around', default: false }],
				callback: async (event) => await this.send('nextRack', { wrap: !!event.options.wrap }),
			},
			prev_rack: {
				name: 'Rack: Previous',
				options: [{ type: 'checkbox', id: 'wrap', label: 'Wrap around', default: false }],
				callback: async (event) => await this.send('prevRack', { wrap: !!event.options.wrap }),
			},
			select_plugin: {
				name: 'Plugin: Open (select a slot)',
				description: 'Selects the plugin in a slot and shows it on the STRIP page; the knobs follow it',
				options: [RACK_OPTION, { type: 'number', id: 'slot', label: 'Slot', default: 1, min: 1, max: 8 }],
				callback: async (event, context) => {
					await this.send('selectSlot', { rack: await this.rackOption(event.options, context), slot: event.options.slot })
				},
			},
			open_last_plugin: {
				name: 'Plugin: Open the last opened (rack)',
				description: 'Selects the rack and shows the STRIP page with the plugin last opened in it (its first plugin if none was opened yet)',
				options: [{ ...RACK_OPTION, default: '1' }, { type: 'number', id: 'offset', label: 'Add to the number', default: 0, min: -64, max: 64 }],
				callback: async (event, context) => {
					await this.send('selectRack', {
						rack: await this.rackOption(event.options, context),
						offset: event.options.offset || 0,
						showRackPage: true,
					})
				},
			},
			next_plugin: { name: 'Plugin: Next in the rack', options: [], callback: async () => await this.send('nextPlugin') },
			prev_plugin: { name: 'Plugin: Previous in the rack', options: [], callback: async () => await this.send('prevPlugin') },
			show_page: {
				name: 'Page: Show',
				options: [{ type: 'dropdown', id: 'page', label: 'Page', default: 'rack', choices: PAGE_CHOICES }],
				callback: async (event) => await this.send('showPage', { page: event.options.page }),
			},

			// ── Rack controls ─────────────────────────────────────────────────
			rack_mute: { name: 'Rack: Mute', ...rackState('rackMute') },
			rack_bypass: { name: 'Rack: Bypass', ...rackState('rackBypass') },
			slot_bypass: {
				name: 'Plugin: Bypass (slot)',
				options: [
					RACK_OPTION,
					{ type: 'number', id: 'slot', label: 'Slot', default: 1, min: 1, max: 8 },
					{ type: 'dropdown', id: 'state', label: 'State', default: 'toggle', choices: STATE_CHOICES },
				],
				callback: async (event, context) => {
					await this.send('slotBypass', {
						rack: await this.rackOption(event.options, context),
						slot: event.options.slot,
						state: event.options.state,
					})
				},
			},
			input_gain_set: { name: 'Rack: Set Input Gain', ...gain('inputGain', false) },
			input_gain_adjust: { name: 'Rack: Adjust Input Gain (relative, for a knob)', ...gain('inputGain', true) },
			output_gain_set: { name: 'Rack: Set Output Gain', ...gain('outputGain', false) },
			output_gain_adjust: { name: 'Rack: Adjust Output Gain (relative, for a knob)', ...gain('outputGain', true) },
			bank: {
				name: 'Rack: A/B Bank',
				options: [
					RACK_OPTION,
					{
						type: 'dropdown',
						id: 'bank',
						label: 'Bank',
						default: 'toggle',
						choices: [
							{ id: 'toggle', label: 'Toggle A/B' },
							{ id: 'A', label: 'A' },
							{ id: 'B', label: 'B' },
						],
					},
				],
				callback: async (event, context) => {
					await this.send('bank', { rack: await this.rackOption(event.options, context), bank: event.options.bank })
				},
			},

			// ── Snapshots, User Keys, tempo ───────────────────────────────────
			recall_snapshot: {
				name: 'Snapshot: Recall',
				options: [
					{
						type: 'textinput',
						id: 'snapshot',
						label: 'Snapshot (number or name)',
						default: '1',
						useVariables: true,
					},
				],
				callback: async (event, context) => {
					await this.send('recallSnapshot', { snapshot: (await context.parseVariablesInString(String(event.options.snapshot))).trim() })
				},
			},
			next_snapshot: { name: 'Snapshot: Next', options: [], callback: async () => await this.send('nextSnapshot') },
			prev_snapshot: { name: 'Snapshot: Previous', options: [], callback: async () => await this.send('prevSnapshot') },
			undo_recall: { name: 'Snapshot: Undo Recall', options: [], callback: async () => await this.send('undoRecall') },
			user_key: {
				name: 'User Key: Press',
				description: 'Runs one of Master Rack\'s 16 User Keys (as its button or F key)',
				options: [{ type: 'number', id: 'key', label: 'User Key', default: 1, min: 1, max: NUM_USER_KEYS }],
				callback: async (event) => await this.send('userKey', { key: event.options.key }),
			},
			tap_tempo: { name: 'Tempo: Tap', options: [], callback: async () => await this.send('tapTempo') },
			set_bpm: {
				name: 'Tempo: Set BPM',
				options: [{ type: 'number', id: 'bpm', label: 'BPM', default: 120, min: 20, max: 600, step: 0.1 }],
				callback: async (event) => await this.send('setBpm', { bpm: event.options.bpm }),
			},
			adjust_bpm: {
				name: 'Tempo: Adjust BPM (relative, for a knob)',
				options: [{ type: 'number', id: 'delta', label: 'Change', default: 1, min: -50, max: 50, step: 0.1 }],
				callback: async (event) => await this.send('setBpm', { delta: event.options.delta }),
			},

			// ── Knobs on the selected plugin (Stream Deck +) ──────────────────
			knob_adjust: {
				name: 'Knob: Turn (relative)',
				description: 'Moves the knob\'s parameter on the selected plugin. Use a negative change for "rotate left". A switch or list parameter moves one step.',
				options: [this.knobOption(), { type: 'number', id: 'delta', label: 'Change (%)', default: 1, min: -100, max: 100, step: 0.1 }],
				callback: async (event) => await this.send('knobAdjust', { knob: event.options.knob, delta: event.options.delta }),
			},
			knob_set: {
				name: 'Knob: Set Value',
				options: [this.knobOption(), { type: 'number', id: 'percent', label: 'Value (%)', default: 50, min: 0, max: 100, step: 0.1 }],
				callback: async (event) => await this.send('knobSet', { knob: event.options.knob, percent: event.options.percent }),
			},
			knob_reset: {
				name: 'Knob: Reset to Default',
				options: [this.knobOption()],
				callback: async (event) => await this.send('knobReset', { knob: event.options.knob }),
			},
			knob_learn: {
				name: 'Knob: Learn',
				description: 'The next control you touch in the plugin\'s editor goes to this knob (for every copy of that plugin). Press again to cancel.',
				options: [this.knobOption()],
				callback: async (event) => await this.send('knobLearn', { knob: event.options.knob }),
			},
			knob_page: {
				name: 'Knob: Page',
				options: [
					{
						type: 'dropdown',
						id: 'page',
						label: 'Page',
						default: 'next',
						choices: [
							{ id: 'next', label: 'Next' },
							{ id: 'prev', label: 'Previous' },
							...Array.from({ length: 8 }, (_, i) => ({ id: String(i + 1), label: `Page ${i + 1}` })),
						],
					},
				],
				callback: async (event) => await this.send('knobPage', { page: event.options.page }),
			},
			knob_clear_map: {
				name: 'Knob: Forget the Learned Knobs of the Plugin',
				description: 'The selected plugin goes back to its own parameter order',
				options: [],
				callback: async () => await this.send('knobClearMap'),
			},
		})
	}

	// ─── Feedbacks ───────────────────────────────────────────────────────────
	initFeedbacks() {
		const rackBool = (name, test, style) => ({
			type: 'boolean',
			name,
			defaultStyle: style,
			options: [RACK_OPTION],
			callback: async (fb, context) => {
				const rack = this.findRack(await this.rackOption(fb.options, context))
				return !!rack && test(rack)
			},
		})

		this.setFeedbackDefinitions({
			connected: {
				type: 'boolean',
				name: 'Connected to Master Rack',
				defaultStyle: { bgcolor: combineRgb(0, 140, 60), color: WHITE },
				options: [],
				callback: () => this.connected,
			},
			rack_colour: {
				type: 'advanced',
				name: 'Rack: Colour (the rack\'s own colour on the button)',
				options: [RACK_OPTION],
				callback: async (fb, context) => {
					const rack = this.findRack(await this.rackOption(fb.options, context))
					const bg = rack && hexToRgb(rack.colour)
					return bg === null || !rack ? {} : { bgcolor: bg, color: contrastText(rack.colour) }
				},
			},
			rack_selected: {
				type: 'boolean',
				name: 'Rack: Is Selected',
				defaultStyle: { bgcolor: combineRgb(0, 110, 220), color: WHITE },
				options: [{ ...RACK_OPTION, default: '1' }],
				callback: async (fb, context) => {
					const rack = this.findRack(await this.rackOption(fb.options, context))
					return !!rack && !!this.state && rack.id === this.state.selected.id
				},
			},
			rack_muted: rackBool('Rack: Is Muted', (r) => r.muted, { bgcolor: combineRgb(200, 30, 30), color: WHITE }),
			rack_bypassed: rackBool('Rack: Is Bypassed', (r) => r.bypassed, { bgcolor: combineRgb(230, 150, 0), color: BLACK }),
			rack_bank_b: rackBool('Rack: Is on Bank B', (r) => r.bank === 'B', { bgcolor: combineRgb(0, 110, 220), color: WHITE }),
			slot_bypassed: {
				type: 'boolean',
				name: 'Plugin: Is Bypassed (slot)',
				defaultStyle: { bgcolor: combineRgb(230, 150, 0), color: BLACK },
				options: [RACK_OPTION, { type: 'number', id: 'slot', label: 'Slot', default: 1, min: 1, max: 8 }],
				callback: async (fb, context) => {
					const rack = this.findRack(await this.rackOption(fb.options, context))
					const plugin = rack && rack.plugins.find((p) => p.slot === fb.options.slot)
					return !!plugin && plugin.bypassed
				},
			},
			snapshot_current: {
				type: 'boolean',
				name: 'Snapshot: Is Current',
				defaultStyle: { bgcolor: combineRgb(0, 140, 60), color: WHITE },
				options: [{ type: 'number', id: 'snapshot', label: 'Snapshot number', default: 1, min: 1, max: 999 }],
				callback: (fb) => !!this.state && this.state.snapshots.current === fb.options.snapshot,
			},
			user_key_active: {
				type: 'boolean',
				name: 'User Key: Is On (a toggle that is on)',
				defaultStyle: { bgcolor: combineRgb(0, 110, 220), color: WHITE },
				options: [{ type: 'number', id: 'key', label: 'User Key', default: 1, min: 1, max: NUM_USER_KEYS }],
				callback: (fb) => {
					const key = this.state && this.state.userKeys[fb.options.key - 1]
					return !!key && key.active
				},
			},
			knob_learning: {
				type: 'boolean',
				name: 'Knob: Is Learning',
				defaultStyle: { bgcolor: combineRgb(200, 30, 30), color: WHITE },
				options: [this.knobOption()],
				callback: (fb) => !!this.state && this.state.knobs.learning === fb.options.knob,
			},
			knob_assigned: {
				type: 'boolean',
				name: 'Knob: Has a Parameter',
				defaultStyle: { bgcolor: combineRgb(40, 40, 48), color: WHITE },
				options: [this.knobOption()],
				callback: (fb) => {
					const knob = this.state && this.state.knobs.list[fb.options.knob - 1]
					return !!knob && knob.assigned
				},
			},
			locked: {
				type: 'boolean',
				name: 'Program: Is Locked',
				defaultStyle: { bgcolor: combineRgb(200, 30, 30), color: WHITE },
				options: [],
				callback: () => !!this.state && this.state.locked,
			},
			cpu_over: {
				type: 'boolean',
				name: 'CPU: Load Over',
				defaultStyle: { bgcolor: combineRgb(200, 30, 30), color: WHITE },
				options: [{ type: 'number', id: 'percent', label: 'Load (%)', default: 80, min: 1, max: 100 }],
				callback: (fb) => !!this.state && Math.max(this.state.cpu, this.state.cpuPeak) >= fb.options.percent,
			},
		})
	}

	// ─── Variables ───────────────────────────────────────────────────────────
	initVariables(rackCount) {
		const defs = [
			{ variableId: 'connection', name: 'Connection (connected / disconnected)' },
			{ variableId: 'selected_rack', name: 'Selected rack: number (G1-G8 for a group)' },
			{ variableId: 'selected_rack_name', name: 'Selected rack: name' },
			{ variableId: 'selected_plugin', name: 'Selected plugin: name' },
			{ variableId: 'selected_slot', name: 'Selected plugin: slot' },
			{ variableId: 'snapshot_number', name: 'Current snapshot: number' },
			{ variableId: 'snapshot_name', name: 'Current snapshot: name' },
			{ variableId: 'bpm', name: 'Tempo (BPM)' },
			{ variableId: 'cpu', name: 'CPU: audio load (%)' },
			{ variableId: 'cpu_peak', name: 'CPU: worst block (%)' },
			{ variableId: 'dropouts', name: 'Dropouts' },
			{ variableId: 'locked', name: 'Locked (yes / no)' },
			{ variableId: 'knob_plugin', name: 'Knobs: plugin under the knobs' },
			{ variableId: 'knob_page', name: 'Knobs: page' },
			{ variableId: 'knob_pages', name: 'Knobs: number of pages' },
			{ variableId: 'touch_name', name: 'TOUCH: parameter' },
			{ variableId: 'touch_value', name: 'TOUCH: value' },
		]

		for (let k = 1; k <= NUM_KNOBS; k++) {
			defs.push({ variableId: `knob_${k}_name`, name: `Knob ${k}: parameter name` })
			defs.push({ variableId: `knob_${k}_value`, name: `Knob ${k}: value` })
			defs.push({ variableId: `knob_${k}_percent`, name: `Knob ${k}: value (%)` })
		}

		for (let k = 1; k <= NUM_USER_KEYS; k++) defs.push({ variableId: `user_key_${k}`, name: `User Key ${k}: label` })

		for (let r = 1; r <= rackCount; r++) {
			defs.push({ variableId: `rack_${r}_name`, name: `Rack ${r}: name` })
			defs.push({ variableId: `rack_${r}_mute`, name: `Rack ${r}: muted (yes / no)` })
			defs.push({ variableId: `rack_${r}_bypass`, name: `Rack ${r}: bypassed (yes / no)` })
			defs.push({ variableId: `rack_${r}_input_gain`, name: `Rack ${r}: input gain (dB)` })
			defs.push({ variableId: `rack_${r}_output_gain`, name: `Rack ${r}: output gain (dB)` })
			defs.push({ variableId: `rack_${r}_plugins`, name: `Rack ${r}: plugins` })
		}

		this.setVariableDefinitions(defs)
	}

	updateVariables() {
		const s = this.state
		const yes = (b) => (b ? 'yes' : 'no')
		const values = {
			connection: 'connected',
			selected_rack: s.selected.id,
			selected_rack_name: s.selected.name,
			selected_plugin: s.selected.plugin,
			selected_slot: s.selected.slot || '',
			snapshot_number: s.snapshots.current || '',
			snapshot_name: s.snapshots.currentName,
			bpm: s.bpm,
			cpu: s.cpu,
			cpu_peak: s.cpuPeak,
			dropouts: s.dropouts,
			locked: yes(s.locked),
			knob_plugin: s.knobs.plugin,
			knob_page: s.knobs.page,
			knob_pages: s.knobs.pages,
			touch_name: s.touch.name,
			touch_value: s.touch.text,
		}

		s.knobs.list.forEach((k, i) => {
			const learning = s.knobs.learning === i + 1
			values[`knob_${i + 1}_name`] = learning ? 'LEARN' : k.assigned ? k.name : '-'
			values[`knob_${i + 1}_value`] = learning ? 'touch a control' : k.assigned ? k.text : ''
			values[`knob_${i + 1}_percent`] = k.assigned ? k.percent : ''
		})

		s.userKeys.forEach((k, i) => (values[`user_key_${i + 1}`] = k.label))

		s.racks.forEach((r, i) => {
			const n = i + 1
			values[`rack_${n}_name`] = r.name
			values[`rack_${n}_mute`] = yes(r.muted)
			values[`rack_${n}_bypass`] = yes(r.bypassed)
			values[`rack_${n}_input_gain`] = r.inputGain
			values[`rack_${n}_output_gain`] = r.outputGain
			values[`rack_${n}_plugins`] = r.plugins.map((p) => p.name).join(', ')
		})

		this.setVariableValues(values)
	}

	// ─── Presets ─────────────────────────────────────────────────────────────
	initPresets(rackCount) {
		const presets = {}
		const id = this.label
		const style = (text, size = 'auto') => ({ text, size, color: WHITE, bgcolor: combineRgb(30, 30, 36) })
		const step = (down, extra = {}) => [{ down, up: [], ...extra }]

		for (let r = 1; r <= rackCount; r++) {
			presets[`rack_${r}`] = {
				type: 'button',
				category: 'Racks',
				name: `Select rack ${r}`,
				style: style(`${r}\\n$(${id}:rack_${r}_name)`, '14'),
				steps: step([{ actionId: 'select_rack', options: { rack: String(r), offset: 0, show: false } }]),
				feedbacks: [
					{ feedbackId: 'rack_colour', options: { rack: String(r) } },
					{ feedbackId: 'rack_selected', options: { rack: String(r) }, style: { bgcolor: combineRgb(0, 110, 220), color: WHITE } },
				],
			}
		}

		presets.selected_mute = {
			type: 'button',
			category: 'Selected rack',
			name: 'Mute the selected rack',
			style: style(`MUTE\\n$(${id}:selected_rack_name)`, '14'),
			steps: step([{ actionId: 'rack_mute', options: { rack: 'selected', state: 'toggle' } }]),
			feedbacks: [{ feedbackId: 'rack_muted', options: { rack: 'selected' }, style: { bgcolor: combineRgb(200, 30, 30), color: WHITE } }],
		}
		presets.selected_bypass = {
			type: 'button',
			category: 'Selected rack',
			name: 'Bypass the selected rack',
			style: style(`BYPASS\\n$(${id}:selected_rack_name)`, '14'),
			steps: step([{ actionId: 'rack_bypass', options: { rack: 'selected', state: 'toggle' } }]),
			feedbacks: [{ feedbackId: 'rack_bypassed', options: { rack: 'selected' }, style: { bgcolor: combineRgb(230, 150, 0), color: BLACK } }],
		}
		presets.next_rack = {
			type: 'button',
			category: 'Selected rack',
			name: 'Next rack',
			style: style('RACK\\n>'),
			steps: step([{ actionId: 'next_rack', options: { wrap: false } }]),
			feedbacks: [],
		}
		presets.prev_rack = {
			type: 'button',
			category: 'Selected rack',
			name: 'Previous rack',
			style: style('RACK\\n<'),
			steps: step([{ actionId: 'prev_rack', options: { wrap: false } }]),
			feedbacks: [],
		}

		// Stream Deck + knobs: turn = the parameter, press = learn (then touch a control in the plugin).
		for (let k = 1; k <= NUM_KNOBS; k++) {
			presets[`knob_${k}`] = {
				type: 'button',
				category: 'Knobs (Stream Deck +)',
				name: `Knob ${k} on the selected plugin`,
				options: { rotaryActions: true },
				style: style(`$(${id}:knob_${k}_name)\\n$(${id}:knob_${k}_value)`, '14'),
				steps: [
					{
						down: [{ actionId: 'knob_learn', options: { knob: k } }],
						up: [],
						rotate_left: [{ actionId: 'knob_adjust', options: { knob: k, delta: -1 } }],
						rotate_right: [{ actionId: 'knob_adjust', options: { knob: k, delta: 1 } }],
					},
				],
				feedbacks: [{ feedbackId: 'knob_learning', options: { knob: k }, style: { bgcolor: combineRgb(200, 30, 30), color: WHITE } }],
			}
		}

		presets.knob_plugin = {
			type: 'button',
			category: 'Knobs (Stream Deck +)',
			name: 'Plugin under the knobs (press: next plugin)',
			style: style(`$(${id}:knob_plugin)\\n$(${id}:knob_page)/$(${id}:knob_pages)`, '14'),
			steps: step([{ actionId: 'next_plugin', options: {} }]),
			feedbacks: [],
		}
		presets.knob_next_page = {
			type: 'button',
			category: 'Knobs (Stream Deck +)',
			name: 'Next knob page',
			style: style('KNOBS\\nPAGE >'),
			steps: step([{ actionId: 'knob_page', options: { page: 'next' } }]),
			feedbacks: [],
		}
		presets.knob_prev_page = {
			type: 'button',
			category: 'Knobs (Stream Deck +)',
			name: 'Previous knob page',
			style: style('KNOBS\\n< PAGE'),
			steps: step([{ actionId: 'knob_page', options: { page: 'prev' } }]),
			feedbacks: [],
		}
		presets.prev_plugin = {
			type: 'button',
			category: 'Knobs (Stream Deck +)',
			name: 'Previous plugin',
			style: style('< PLUGIN'),
			steps: step([{ actionId: 'prev_plugin', options: {} }]),
			feedbacks: [],
		}
		presets.next_plugin = {
			type: 'button',
			category: 'Knobs (Stream Deck +)',
			name: 'Next plugin',
			style: style('PLUGIN >'),
			steps: step([{ actionId: 'next_plugin', options: {} }]),
			feedbacks: [],
		}

		presets.snapshot_next = {
			type: 'button',
			category: 'Snapshots',
			name: 'Next snapshot',
			style: style(`NEXT\\n$(${id}:snapshot_name)`, '14'),
			steps: step([{ actionId: 'next_snapshot', options: {} }]),
			feedbacks: [],
		}
		presets.snapshot_prev = {
			type: 'button',
			category: 'Snapshots',
			name: 'Previous snapshot',
			style: style('PREV\\nSNAPSHOT', '14'),
			steps: step([{ actionId: 'prev_snapshot', options: {} }]),
			feedbacks: [],
		}
		presets.snapshot_undo = {
			type: 'button',
			category: 'Snapshots',
			name: 'Undo recall',
			style: style('UNDO\\nRECALL', '14'),
			steps: step([{ actionId: 'undo_recall', options: {} }]),
			feedbacks: [],
		}

		for (let k = 1; k <= NUM_USER_KEYS; k++) {
			presets[`user_key_${k}`] = {
				type: 'button',
				category: 'User Keys',
				name: `User Key ${k}`,
				style: style(`$(${id}:user_key_${k})`, '14'),
				steps: step([{ actionId: 'user_key', options: { key: k } }]),
				feedbacks: [{ feedbackId: 'user_key_active', options: { key: k }, style: { bgcolor: combineRgb(0, 110, 220), color: WHITE } }],
			}
		}

		presets.tap = {
			type: 'button',
			category: 'Tempo and CPU',
			name: 'Tap tempo',
			style: style(`TAP\\n$(${id}:bpm)`, '14'),
			steps: step([{ actionId: 'tap_tempo', options: {} }]),
			feedbacks: [],
		}
		presets.cpu = {
			type: 'button',
			category: 'Tempo and CPU',
			name: 'CPU load (red when over 80 %)',
			style: style(`CPU\\n$(${id}:cpu)%\\npeak $(${id}:cpu_peak)%`, '14'),
			steps: step([{ actionId: 'show_page', options: { page: 'cpu' } }]),
			feedbacks: [{ feedbackId: 'cpu_over', options: { percent: 80 }, style: { bgcolor: combineRgb(200, 30, 30), color: WHITE } }],
		}

		this.setPresetDefinitions(presets)
	}
}

runEntrypoint(MasterRackInstance, [])
