import defu from "defu";
import { defineHastPlugin } from "satteri";
import { createStarryNight } from "@wooorm/starry-night";
import parse from "@microflash/fenceparser";
import { customGrammars } from "./grammars/index.js";

/**
 * @typedef {import("satteri").HastNode} HastNode
 * @typedef {import("satteri").HastVisitorContext} HastVisitorContext
 * @typedef {Extract<HastNode, { type: "element" }>} HastElement
 * @typedef {Extract<HastNode, { type: "text" }>} HastText
 */

/**
 * @typedef {Record<string, any>} FenceMeta
 */

/**
 * @typedef {object} SectionOptions
 * @property {string} namespace
 * @property {string} language
 */

/**
 * @typedef {object} HeaderPlugin
 * @property {"header"} type
 * @property {(meta: FenceMeta) => Record<string, any>} [opts]
 * @property {(opts: SectionOptions & Record<string, any>) => HastNode | HastNode[] | undefined | null | void} apply
 */

/**
 * @typedef {object} LinePlugin
 * @property {"line"} type
 * @property {(meta: FenceMeta) => Record<string, any>} [opts]
 * @property {(opts: Record<string, any>, node: HastElement) => HastElement | undefined | null | void} apply
 */

/**
 * @typedef {object} Options
 * @property {string} [namespace]
 * @property {Parameters<typeof createStarryNight>[0]} [grammars]
 * @property {Record<string, string>} [aliases]
 * @property {string[]} [plainText]
 * @property {Array<HeaderPlugin | LinePlugin>} [plugins]
 * @property {boolean} [allowMissingScopes]
 */

/**
 * @typedef {object} MappedLines
 * @property {HastNode[]} children
 * @property {number} totalLines
 */

const listFormatUnit = new Intl.ListFormat("en", { type: "unit" });
const prefix = "language-";
const defaults = {
	namespace: "hl",
	aliases: {},
	plainText: [],
	plugins: []
};

/**
 * @param {HeaderPlugin | LinePlugin} plugin
 * @returns {plugin is LinePlugin}
 */
const isLinePlugin = plugin => plugin.type === "line" && typeof plugin.apply === "function";

/**
 * @param {HeaderPlugin | LinePlugin} plugin
 * @returns {plugin is HeaderPlugin}
 */
const isHeaderPlugin = plugin => plugin.type === "header" && typeof plugin.apply === "function";

/**
 * Create a Satteri HAST plugin that highlights fenced code with Starry Night.
 *
 * @param {Options} [options]
 * @returns {ReturnType<typeof defineHastPlugin>}
 */
export default function satteriStarryNight(options = {}) {
	const {
		namespace,
		grammars = customGrammars,
		aliases,
		plainText,
		plugins,
		allowMissingScopes
	} = defu(options, defaults);

	/** @type {HeaderPlugin[]} */
	const headerPlugins = [];
	/** @type {LinePlugin[]} */
	const linePlugins = [];

	for (const plugin of plugins) {
		if (isHeaderPlugin(plugin)) headerPlugins.push(plugin);
		else if (isLinePlugin(plugin)) linePlugins.push(plugin);
	}

	const headerOptPlugins = headerPlugins.filter(plugin => Boolean(plugin.opts));
	const lineOptPlugins = linePlugins.filter(plugin => Boolean(plugin.opts));

	const hasHeaderPlugins = headerPlugins.length > 0;
	const hasLinePlugins = linePlugins.length > 0;

	const plainTextSet = new Set(plainText);
	const headerClass = [`${namespace}-header`];
	const wrapperClass = [namespace];

	/** @type {Map<string, string | null>} */
	const scopeCache = new Map();

	const starryNightPromise = createStarryNight(grammars);
	let starryNight;
	let checked = false;

	/**
	 * @param {string} language
	 * @returns {string | null}
	 */
	const resolveScope = language => {
		let scope = scopeCache.get(language);
		if (scope === undefined) {
			scope = starryNight.flagToScope(aliases[language] || language) ?? null;
			scopeCache.set(language, scope);
		}
		return scope;
	};

	/**
	 * Highlight code with optional `<language>{range}` overrides from fence meta.
	 *
	 * @param {string} code
	 * @param {string | null} defaultScope
	 * @param {FenceMeta} meta
	 * @returns {HastNode[]}
	 */
	const highlightCode = (code, defaultScope, meta) => {
		/** @type {Array<{ scope: string | null, lines: Iterable<number> }>} */
		const overrides = [];

		for (const [key, value] of Object.entries(meta)) {
			if (!isLineRange(value)) continue;

			if (plainTextSet.has(key)) {
				overrides.push({ scope: null, lines: value });
				continue;
			}

			const overrideScope = resolveScope(key);
			if (overrideScope) {
				overrides.push({ scope: overrideScope, lines: value });
			}
		}

		// Fast path: no language ranges in meta
		if (overrides.length === 0) {
			return defaultScope
				? starryNight.highlight(code, defaultScope).children
				: [{ type: "text", value: code }];
		}

		// Split while keeping original line endings (\r\n, \n, \r) intact
		const lines = code.match(/[^\r\n]*(?:\r?\n|\r|$)/g) ?? [];
		if (lines[lines.length - 1] === "") lines.pop();

		/** @type {Array<string | null>} */
		const lineScopes = new Array(lines.length).fill(defaultScope);

		for (const { scope, lines: range } of overrides) {
			for (const lineNumber of range) {
				const idx = lineNumber - 1;
				if (idx >= 0 && idx < lines.length) {
					lineScopes[idx] = scope;
				}
			}
		}

		// Group contiguous lines sharing the same scope
		/** @type {Array<{ scope: string | null, parts: string[] }>} */
		const chunks = [];
		for (let i = 0; i < lines.length; i++) {
			const scope = lineScopes[i];
			const prev = chunks[chunks.length - 1];
			if (prev && prev.scope === scope) {
				prev.parts.push(lines[i]);
			} else {
				chunks.push({ scope, parts: [lines[i]] });
			}
		}

		// Highlight each chunk and stitch HAST children together
		/** @type {HastNode[]} */
		const children = [];
		for (const chunk of chunks) {
			const text = chunk.parts.join("");
			if (chunk.scope) {
				children.push(...starryNight.highlight(text, chunk.scope).children);
			} else {
				children.push({ type: "text", value: text });
			}
		}

		return children;
	};

	/**
	 * @param {FenceMeta} meta
	 * @param {string} language
	 * @returns {HastNode[]}
	 */
	const buildHeader = (meta, language) => {
		const sectionOpts = Object.assign({ namespace, language }, ...headerOptPlugins.map(plugin => plugin.opts(meta)));
		const nodes = [];

		for (const plugin of headerPlugins) {
			const result = plugin.apply(sectionOpts);
			if (!result) continue;
			if (Array.isArray(result)) nodes.push(...result);
			else nodes.push(result);
		}

		return nodes;
	};

	return defineHastPlugin({
		name: "satteri-starry-night",

		async before() {
			starryNight = await starryNightPromise;

			if (!allowMissingScopes && !checked) {
				const missingScopes = starryNight.missingScopes();

				if (missingScopes.length > 0) {
					console.warn(
						"[satteri-starry-night] Unexpected missing scope" +
						(missingScopes.length === 1 ? "" : "s") +
						" likely needed for highlighting to work: " +
						listFormatUnit.format(missingScopes.map(d => "`" + d + "`"))
					);
				}

				checked = true;
			}
		},

		element: {
			filter: ["pre"],

			/**
			 * @param {Readonly<HastElement>} container
			 * @param {HastVisitorContext} ctx
			 */
			visit(container, ctx) {
				const node = container.children[0];

				if (!node || node.type !== "element" || node.tagName !== "code") {
					return;
				}

				const language = extractLanguage(node);
				if (!language) {
					return;
				}

				const isPlainText = plainTextSet.has(language);
				const scope = isPlainText ? null : resolveScope(language);

				if (!isPlainText && !scope) {
					console.warn(
						`[satteri-starry-night] Unexpected unknown language \`${language}\` defined with \`${prefix}\` class, expected a known name`
					);
					return;
				}

				const meta = parseMeta(node);
				let rawCode = ctx.textContent(node);
				let diffInserted;
				let diffDeleted;

				if (meta.diff) {
					const diff = extractInlineDiff(rawCode);
					rawCode = diff.code;
					diffInserted = diff.inserted;
					diffDeleted = diff.deleted;
				}

				const blockNodes = [];

				if (hasHeaderPlugins) {
					const headerNodes = buildHeader(meta, language);
					if (headerNodes.length > 0) {
						blockNodes.push({
							type: "element",
							tagName: "div",
							properties: { className: headerClass },
							children: headerNodes
						});
					}
				}

				const fragmentChildren = highlightCode(rawCode, scope, meta);

				let codeChildren = fragmentChildren;
				const codeProperties = {
					tabIndex: 0,
					...node.properties
				};
				let dataDiff = false;

				if (hasLinePlugins) {
					const lineMeta = {
						...meta,
						output: detectPromptOutput(rawCode, meta["$"]),
						inserted: diffInserted,
						deleted: diffDeleted
					};
					const lineOpts = Object.assign({}, ...lineOptPlugins.map(plugin => plugin.opts(lineMeta)));
					dataDiff = Boolean(lineOpts.diff);

					const { children: lineChildren, totalLines } = mapLines(
						fragmentChildren,
						(children, lineNumber) => {
							let line = {
								type: "element",
								tagName: "span",
								properties: { dataLineNumber: lineNumber },
								children
							};
							for (const plugin of linePlugins) {
								line = plugin.apply(lineOpts, line) ?? line;
							}
							return line;
						}
					);

					codeChildren = lineChildren;
					codeProperties.style = `--hl-line-gutter: ${String(totalLines).length}`;
				}

				blockNodes.push({
					type: "element",
					tagName: "pre",
					properties: { ...container.properties, dataDiff },
					children: [
						{
							type: "element",
							tagName: "code",
							properties: codeProperties,
							children: codeChildren,
							...(node.data ? { data: { ...node.data } } : {})
						}
					],
					...(container.data ? { data: { ...container.data } } : {})
				});

				ctx.replaceNode(container, {
					type: "element",
					tagName: "div",
					properties: { className: wrapperClass },
					children: blockNodes
				});
			}
		}
	});
}

/**
 * Read the language from `data.lang` or from a `language-*` class.
 *
 * @param {HastElement} node
 * @returns {string | undefined}
 */
function extractLanguage(node) {
	if (typeof node.data?.lang === "string" && node.data.lang.length > 0) {
		return node.data.lang;
	}

	const classes = node.properties?.className;
	if (Array.isArray(classes)) {
		for (const name of classes) {
			if (typeof name === "string" && name.startsWith(prefix)) {
				return name.slice(prefix.length);
			}
		}
	}

	return undefined;
}

/**
 * Parse the fence meta string. Return an empty object on failure.
 *
 * @param {HastElement} node
 * @returns {FenceMeta}
 */
function parseMeta(node) {
	const raw = node?.data?.meta;
	if (!raw) return {};

	const hasDiff = /(?:^|\s)diff(?:\s|$)/.test(raw);
	const cleaned = hasDiff ? raw.replace(/(?:^|\s)diff(?=\s|$)/g, " ").trim() : raw;

	let parsed = {};
	if (cleaned) {
		try {
			parsed = parse(cleaned);
		} catch {
			parsed = {};
		}
	}

	if (hasDiff) parsed.diff = true;
	return parsed;
}

/**
 * Check if a fence meta value is a line-number range (iterable of numbers, not a string).
 *
 * @param {unknown} value
 * @returns {value is Iterable<number>}
 */
function isLineRange(value) {
	if (typeof value === "string" || value == null) return false;
	if (Array.isArray(value)) return value.length > 0 && typeof value[0] === "number";
	return typeof value[Symbol.iterator] === "function";
}

/**
 * Strip standard 1-column Git diff markers (`+`, `-`, or context ` `) from each line
 * and return the cleaned code plus 1-based inserted/deleted line numbers.
 *
 * @param {string} code
 * @returns {{ code: string, inserted: number[], deleted: number[] }}
 */
function extractInlineDiff(code) {
	const lines = code.match(/[^\r\n]*(?:\r?\n|\r|$)/g) ?? [];
	if (lines[lines.length - 1] === "") lines.pop();

	const inserted = [];
	const deleted = [];
	const cleaned = [];

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const first = line[0];

		if (first === "+") {
			inserted.push(i + 1);
			cleaned.push(line.slice(1));
		} else if (first === "-") {
			deleted.push(i + 1);
			cleaned.push(line.slice(1));
		} else if (first === " ") {
			cleaned.push(line.slice(1));
		} else {
			cleaned.push(line);
		}
	}

	return {
		code: cleaned.join(""),
		inserted,
		deleted
	};
}

/**
 * Auto-detect output lines following prompt markers.
 * Lines after a prompt are treated as output until the next prompt,
 * ignoring blank lines immediately preceding a prompt or at the end.
 *
 * @param {string} code
 * @param {Iterable<number> | undefined} promptLines
 * @returns {number[] | undefined}
 */
function detectPromptOutput(code, promptLines) {
	if (!promptLines) return undefined;

	const prompts = new Set(promptLines);
	if (prompts.size === 0) return undefined;

	const lines = code.match(/[^\r\n]*(?:\r?\n|\r|$)/g) ?? [];
	if (lines[lines.length - 1] === "") lines.pop();

	const output = [];
	const pendingBlanks = [];
	let inOutput = false;

	for (let i = 0; i < lines.length; i++) {
		const lineNumber = i + 1;

		if (prompts.has(lineNumber)) {
			pendingBlanks.length = 0;
			inOutput = true;
			continue;
		}

		if (!inOutput) continue;

		if (lines[i].trim().length === 0) {
			pendingBlanks.push(lineNumber);
		} else {
			if (pendingBlanks.length > 0) {
				output.push(...pendingBlanks);
				pendingBlanks.length = 0;
			}
			output.push(lineNumber);
		}
	}

	return output.length > 0 ? output : undefined;
}

/**
 * Split highlighted nodes into lines and wrap each line with `createLine`.
 *
 * @param {HastNode[]} children
 * @param {(children: HastNode[], lineNumber: number) => HastElement} createLine
 * @returns {MappedLines}
 */
function mapLines(children, createLine) {
	const newLine = /\r?\n|\r/g;
	const replacement = [];
	let index = -1;
	let start = 0;
	let startTextRemainder = "";
	let lineNumber = 0;

	while (++index < children.length) {
		const child = children[index];

		if (child.type === "text") {
			let textStart = 0;
			newLine.lastIndex = 0;
			let match = newLine.exec(child.value);

			while (match) {
				const line = children.slice(start, index);

				if (startTextRemainder) {
					line.unshift({ type: "text", value: startTextRemainder });
					startTextRemainder = "";
				}

				if (match.index > textStart) {
					line.push({
						type: "text",
						value: child.value.slice(textStart, match.index)
					});
				}

				lineNumber += 1;
				replacement.push(createLine(line, lineNumber), {
					type: "text",
					value: match[0]
				});

				start = index + 1;
				textStart = match.index + match[0].length;
				match = newLine.exec(child.value);
			}

			if (start === index + 1) {
				startTextRemainder = child.value.slice(textStart);
			}
		}
	}

	const line = children.slice(start);
	if (startTextRemainder) {
		line.unshift({ type: "text", value: startTextRemainder });
	}

	if (line.length > 0) {
		lineNumber += 1;
		replacement.push(createLine(line, lineNumber));
	}

	return {
		children: replacement,
		totalLines: lineNumber
	};
}
