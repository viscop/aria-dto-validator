// SPDX-License-Identifier: MIT

var result = validate(policy, userDTO, backendDTO);
return result;

// ============================================================================
// Message Resolution Helpers
// ============================================================================

/**
 * Creates a deep clone of policy/rule values while preserving functions.
 *
 * The validator normalizes a few rule fields internally. Cloning rules at the
 * entry point keeps caller-owned policies reusable without requiring JSON-safe
 * cloning, which would drop function-based messages.
 *
 * @param {*} value
 * @returns {*}
 */
function cloneRuleValue(value) {
    var i;
    var k;
    var out;

    if (value === null || value === undefined) return value;
    if (typeof value !== "object") return value;
    if (Object.prototype.toString.call(value) === "[object Date]") {
        return new Date(value.getTime());
    }
    if (Object.prototype.toString.call(value) === "[object RegExp]") {
        out = new RegExp(
            value.source,
            (value.global ? "g" : "") +
            (value.ignoreCase ? "i" : "") +
            (value.multiline ? "m" : "")
        );
        out.lastIndex = value.lastIndex;
        return out;
    }

    if (Array.isArray(value)) {
        out = [];
        for (i = 0; i < value.length; i++) {
            out[i] = cloneRuleValue(value[i]);
        }
        return out;
    }

    out = {};
    for (k in value) {
        if (Object.prototype.hasOwnProperty.call(value, k)) {
            out[k] = cloneRuleValue(value[k]);
        }
    }
    return out;
}

/**
 * Creates a shallow merged context object.
 *
 * Existing keys from baseCtx are copied first, then extraCtx overwrites/adds keys.
 *
 * @param {Object} baseCtx
 * @param {Object} extraCtx
 * @returns {Object}
 */
function mergeContext(baseCtx, extraCtx) {
    var out = {};
    var k;

    if (baseCtx && typeof baseCtx === "object") {
        for (k in baseCtx) {
            if (Object.prototype.hasOwnProperty.call(baseCtx, k)) {
                out[k] = baseCtx[k];
            }
        }
    }

    if (extraCtx && typeof extraCtx === "object") {
        for (k in extraCtx) {
            if (Object.prototype.hasOwnProperty.call(extraCtx, k)) {
                out[k] = extraCtx[k];
            }
        }
    }

    return out;
}

/**
 * Resolves a configured message value.
 *
 * Supported forms:
 * - string: returned as-is
 * - function(ctx): invoked lazily and its return value is converted to string
 *
 * If the candidate is missing, throws, or returns null/undefined, the fallback
 * message is returned.
 *
 * @param {string|Function|*} messageCandidate
 * @param {string} fallback
 * @param {Object} ctx
 * @returns {string}
 */
function resolveConfiguredMessage(messageCandidate, fallback, ctx) {
    if (typeof messageCandidate === "function") {
        try {
            var result = messageCandidate(ctx || {});
            if (result === null || result === undefined) return fallback;
            return String(result);
        } catch (e) {
            return fallback;
        }
    }

    if (typeof messageCandidate === "string") {
        return messageCandidate;
    }

    return fallback;
}

/**
 * Resolves errorMessage from a rule/schema.
 *
 * @param {Object} source
 * @param {string} fallback
 * @param {Object} ctx
 * @returns {string}
 */
function resolveErrorMessage(source, fallback, ctx) {
    return resolveConfiguredMessage(source && source.errorMessage, fallback, ctx);
}

/**
 * Resolves missingMessage from a rule/schema.
 *
 * @param {Object} source
 * @param {string} fallback
 * @param {Object} ctx
 * @returns {string}
 */
function resolveMissingMessage(source, fallback, ctx) {
    return resolveConfiguredMessage(source && source.missingMessage, fallback, ctx);
}

/**
 * Resolves warningMessage from a rule/schema.
 *
 * If warningMessage is not configured, falls back to missingMessage for
 * compatibility with existing onMissing:"warn" policies.
 *
 * @param {Object} source
 * @param {string} fallback
 * @param {Object} ctx
 * @returns {string}
 */
function resolveWarningMessage(source, fallback, ctx) {
    var warning = resolveConfiguredMessage(source && source.warningMessage, null, ctx);
    if (warning !== null) return warning;
    return resolveMissingMessage(source, fallback, ctx);
}

/**
 * Resolves a rule option that may be configured as a lazy provider function.
 * Providers are invoked only when validation reaches the corresponding option.
 *
 * @param {Object} rule
 * @param {string} optionName
 * @param {Object} ctx
 * @returns {{ok:boolean,value?:*,error?:*}}
 */
function resolveRuleOption(rule, optionName, ctx) {
    var configuredValue = rule && rule[optionName];

    if (typeof configuredValue !== "function") {
        return { ok: true, value: configuredValue };
    }

    var providerContext = mergeContext(ctx, {
        rule: rule,
        schema: rule,
        option: optionName
    });

    try {
        return {
            ok: true,
            value: configuredValue(providerContext)
        };
    } catch (e) {
        return {
            ok: false,
            error: e
        };
    }
}

// ============================================================================
// Pair-Compare (userDTO vs backendDTO) - Object/Array containment with recursion
// v1: objectMode + arrayDefault + optional arrayRules (no include/exclude yet)
// ============================================================================

/**
 * Validates that selected parts of userDTO are contained in backendDTO by comparing
 * two resolved roots (leftPath vs rightPath) and applying recursive object/array comparison.
 *
 * errorMessage may be a string or a function(ctx).
 *
 * @param {Object} rule
 * @param {Object} userDTO
 * @param {Object} backendDTO
 * @returns {{valid:boolean, error?:string}}
 */
function validateObjectPair(rule, userDTO, backendDTO) {
    /**
     * Creates a successful object-compare result.
     *
     * @returns {{valid:boolean}}
     */
    function ok() { return { valid: true }; }

    /**
     * Creates a failed object-compare result using the rule's configured message.
     *
     * @param {string} msg
     * @returns {{valid:boolean, error:string}}
     */
    function err(msg) {
        return {
            valid: false,
            error: resolveErrorMessage(rule, msg, {
                rule: rule,
                schema: rule,
                userDTO: userDTO,
                backendDTO: backendDTO,
                code: "object.compare",
                reason: msg
            })
        };
    }

    if (!userDTO || !backendDTO) {
        return err("Object-compare requires both userDTO and backendDTO.");
    }

    var leftRoots = rule.leftPath;
    var rightRoots = rule.rightPath;

    if (leftRoots === undefined || rightRoots === undefined) {
        return err("Object-compare requires leftPath and rightPath.");
    }

    leftRoots = Array.isArray(leftRoots) ? leftRoots : [leftRoots];
    rightRoots = Array.isArray(rightRoots) ? rightRoots : [rightRoots];

    if (leftRoots.length !== rightRoots.length) {
        return err("leftPath and rightPath must have the same number of entries.");
    }

    var objectMode = (rule.objectMode === "subset") ? "subset" : "deepEqual";

    var arrayDefault = rule.arrayDefault || {
        quantifier: "all",
        distinct: true
    };

    var arrayRules = Array.isArray(rule.arrayRules) ? rule.arrayRules : [];

    for (var i = 0; i < leftRoots.length; i++) {
        var lp = leftRoots[i];
        var rp = rightRoots[i];

        var leftVals = resolvePath(userDTO, lp, { strictPath: false });
        var rightVals = resolvePath(backendDTO, rp, { strictPath: false });

        var maxLen = Math.max(leftVals.length, rightVals.length);

        if (maxLen === 0) {
            var miss = "Missing compare root path(s): leftPath='" + lp + "', rightPath='" + rp + "'";
            return err(miss);
        }

        for (var k = 0; k < maxLen; k++) {
            var L = (leftVals.length > k) ? leftVals[k] : undefined;
            var R = (rightVals.length > k) ? rightVals[k] : undefined;

            var cmp = compareValue(L, R, lp, objectMode, arrayDefault, arrayRules);
            if (!cmp.ok) return err(cmp.msg || ("Mismatch at " + cmp.path));
        }
    }

    return ok();
}

/**
 * Compares two values recursively.
 *
 * @param {*} left
 * @param {*} right
 * @param {string} curPath
 * @param {"subset"|"deepEqual"} objectMode
 * @param {Object} arrayDefault
 * @param {Array<Object>} arrayRules
 * @returns {{ok:boolean, path?:string, msg?:string}}
 */
function compareValue(left, right, curPath, objectMode, arrayDefault, arrayRules) {
    if (left === right) return { ok: true };

    if (left === null || left === undefined) return { ok: false, path: curPath, msg: "Left is null/undefined" };
    if (right === null || right === undefined) return { ok: false, path: curPath, msg: "Right is null/undefined" };

    var leftIsArr = Array.isArray(left);
    var rightIsArr = Array.isArray(right);

    if (leftIsArr || rightIsArr) {
        if (!(leftIsArr && rightIsArr)) return { ok: false, path: curPath, msg: "Type mismatch (array vs non-array)" };
        var rule = getArrayRuleForPath(curPath, arrayDefault, arrayRules);
        return compareArraysContains(left, right, curPath, objectMode, arrayDefault, arrayRules, rule);
    }

    var leftType = typeof left;
    var rightType = typeof right;

    if (leftType !== rightType) return { ok: false, path: curPath, msg: "Type mismatch" };

    if (leftType !== "object") {
        return (left === right)
            ? { ok: true }
            : { ok: false, path: curPath, msg: "Value mismatch" };
    }

    return compareObjects(left, right, curPath, objectMode, arrayDefault, arrayRules);
}

/**
 * Compares two objects recursively using subset or deepEqual semantics.
 *
 * @param {Object} leftObj
 * @param {Object} rightObj
 * @param {string} curPath
 * @param {"subset"|"deepEqual"} objectMode
 * @param {Object} arrayDefault
 * @param {Array<Object>} arrayRules
 * @returns {{ok:boolean, path?:string, msg?:string}}
 */
function compareObjects(leftObj, rightObj, curPath, objectMode, arrayDefault, arrayRules) {
    for (var k in leftObj) {
        if (!Object.prototype.hasOwnProperty.call(leftObj, k)) continue;

        var nextPath = curPath ? (curPath + "." + k) : k;

        if (!Object.prototype.hasOwnProperty.call(rightObj, k)) {
            return { ok: false, path: nextPath, msg: "Missing key on right: " + k };
        }

        var cmp = compareValue(leftObj[k], rightObj[k], nextPath, objectMode, arrayDefault, arrayRules);
        if (!cmp.ok) return cmp;
    }

    if (objectMode === "deepEqual") {
        for (var r in rightObj) {
            if (!Object.prototype.hasOwnProperty.call(rightObj, r)) continue;
            if (!Object.prototype.hasOwnProperty.call(leftObj, r)) {
                var extraPath = curPath ? (curPath + "." + r) : r;
                return { ok: false, path: extraPath, msg: "Extra key on right: " + r };
            }
        }
    }

    return { ok: true };
}

/**
 * Resolves the applicable array rule for the current array path.
 * The most specific matching rule wins; if none matches, the default rule is used.
 *
 * @param {string} curPath
 * @param {Object} arrayDefault
 * @param {Array<Object>} arrayRules
 * @returns {Object}
 */
function getArrayRuleForPath(curPath, arrayDefault, arrayRules) {
    var best = null;
    var bestLen = -1;

    for (var i = 0; i < arrayRules.length; i++) {
        var r = arrayRules[i];
        if (!r || typeof r.path !== "string") continue;

        if (pathMatches(r.path, curPath)) {
            if (r.path.length > bestLen) {
                best = r;
                bestLen = r.path.length;
            }
        }
    }

    if (!best) return arrayDefault;

    var out = {};
    for (var k in arrayDefault) out[k] = arrayDefault[k];
    for (var kk in best) if (kk !== "path") out[kk] = best[kk];
    return out;
}

/**
 * Checks if a rule path matches a current path.
 * Numeric indices are normalized to [*] so that rules can be written once.
 *
 * @param {string} rulePath
 * @param {string} curPath
 * @returns {boolean}
 */
function pathMatches(rulePath, curPath) {
    /**
     * Normalizes concrete array indexes to wildcard notation for path matching.
     *
     * @param {string} p
     * @returns {string}
     */
    function norm(p) {
        return String(p).replace(/\[\d+\]/g, "[*]");
    }
    return norm(curPath).indexOf(norm(rulePath)) !== -1;
}

/**
 * Compares arrays using containment semantics, where membership is tested by deep comparison.
 *
 * @param {Array} leftArr
 * @param {Array} rightArr
 * @param {string} curPath
 * @param {"subset"|"deepEqual"} objectMode
 * @param {Object} arrayDefault
 * @param {Array<Object>} arrayRules
 * @param {Object} rule
 * @returns {{ok:boolean, path?:string, msg?:string}}
 */
function compareArraysContains(leftArr, rightArr, curPath, objectMode, arrayDefault, arrayRules, rule) {
    var quant = rule.quantifier || "all";
    var distinct = (rule.distinct === true);

    /**
     * Checks whether a left-side element is represented in the right-side array.
     *
     * @param {*} elem
     * @returns {boolean}
     */
    function elemFound(elem) {
        for (var j = 0; j < rightArr.length; j++) {
            var cmp = compareValue(elem, rightArr[j], curPath + "[*]", objectMode, arrayDefault, arrayRules);
            if (cmp.ok) return true;
        }
        return false;
    }

    var leftList = leftArr;
    if (distinct) {
        leftList = [];
        var seen = {};
        for (var i = 0; i < leftArr.length; i++) {
            var key = safeStableStringify(leftArr[i]);
            if (!seen[key]) { seen[key] = true; leftList.push(leftArr[i]); }
        }
    }

    for (var x = 0; x < leftList.length; x++) {
        var found = elemFound(leftList[x]);

        if (quant === "any" && found) return { ok: true };
        if (quant === "none" && found) return { ok: false, path: curPath, msg: "Array contains a forbidden element" };
        if (quant === "all" && !found) return { ok: false, path: curPath, msg: "Array is missing required element" };
    }

    if (quant === "any") return { ok: false, path: curPath, msg: "No array element matched but at least one was required" };
    return { ok: true };
}

/**
 * Creates a stable string representation of a value for deduplication purposes.
 *
 * @param {*} val
 * @returns {string}
 */
function safeStableStringify(val) {
    try {
        return stableStringify(val);
    } catch (e) {
        try { return JSON.stringify(val); } catch (e2) { return String(val); }
    }
}

/**
 * Deterministic JSON-like stringify:
 * - object keys are sorted
 * - arrays keep order
 *
 * @param {*} val
 * @returns {string}
 */
function stableStringify(val) {
    if (val === null) return "null";
    var t = typeof val;
    if (t === "number" || t === "boolean") return String(val);
    if (t === "string") return JSON.stringify(val);

    if (Array.isArray(val)) {
        var outA = [];
        for (var i = 0; i < val.length; i++) outA.push(stableStringify(val[i]));
        return "[" + outA.join(",") + "]";
    }

    if (t === "object") {
        var keys = [];
        for (var k in val) if (Object.prototype.hasOwnProperty.call(val, k)) keys.push(k);
        keys.sort();

        var outO = [];
        for (var j = 0; j < keys.length; j++) {
            var kk = keys[j];
            outO.push(JSON.stringify(kk) + ":" + stableStringify(val[kk]));
        }
        return "{" + outO.join(",") + "}";
    }

    return JSON.stringify(String(val));
}

/**
 * Tokenizes a path string into a sequence of tokens:
 * - {type:"prop", key:"name"}
 * - {type:"index", index:"*"} or {type:"index", index:0}
 *
 * Supported syntax examples:
 * - a.b.c
 * - a[0].b[*].c
 * - ["any.other.properties-yes"].key
 * - root["a.b"]["c-d"][0].x
 *
 * Limitations:
 * - Identifiers in dot notation are limited to [A-Za-z0-9_]
 * - Bracket notation supports single or double quotes.
 * - Minimal escape support inside quotes: \" \\ \n \t
 *
 * @param {string} path
 * @returns {Array<{type:"prop"|"index", key?:string, index?:number|string}>}
 */
function tokenizePath(path) {
    var tokens = [];
    var i = 0;

    /**
     * Checks whether a character is valid in dot-notation identifiers.
     *
     * @param {string} ch
     * @returns {boolean}
     */
    function isIdentChar(ch) {
        return /[A-Za-z0-9_]/.test(ch);
    }

    /**
     * Reads an identifier from the current parser position.
     *
     * @returns {string}
     */
    function readIdentifier() {
        var start = i;
        while (i < path.length && isIdentChar(path.charAt(i))) i++;
        return path.substring(start, i);
    }

    /**
     * Reads a quoted bracket-notation key from the current parser position.
     *
     * @returns {string|null}
     */
    function readQuotedString() {
        var quote = path.charAt(i);
        i++;
        var out = "";
        while (i < path.length) {
            var ch = path.charAt(i);
            if (ch === "\\") {
                var nxt = path.charAt(i + 1);
                if (nxt === "n") out += "\n";
                else if (nxt === "t") out += "\t";
                else out += nxt;
                i += 2;
                continue;
            }
            if (ch === quote) {
                i++;
                return out;
            }
            out += ch;
            i++;
        }
        return null;
    }

    while (i < path.length) {
        var ch = path.charAt(i);

        if (ch === ".") { i++; continue; }
        if (/\s/.test(ch)) { i++; continue; }

        if (ch === "[") {
            i++;
            while (i < path.length && /\s/.test(path.charAt(i))) i++;

            if (i >= path.length) throw new Error("Invalid path: unterminated '['");

            var inner = path.charAt(i);

            if (inner === "\"" || inner === "'") {
                var key = readQuotedString();
                if (key === null) throw new Error("Invalid path: unterminated string in brackets");
                while (i < path.length && /\s/.test(path.charAt(i))) i++;
                if (path.charAt(i) !== "]") throw new Error("Invalid path: missing closing ]");
                i++;
                tokens.push({ type: "prop", key: key });
                continue;
            }

            if (inner === "*") {
                i++;
                while (i < path.length && /\s/.test(path.charAt(i))) i++;
                if (path.charAt(i) !== "]") throw new Error("Invalid path: missing closing ]");
                i++;
                tokens.push({ type: "index", index: "*" });
                continue;
            }

            var numStart = i;
            while (i < path.length && /[0-9]/.test(path.charAt(i))) i++;
            if (numStart === i) throw new Error("Invalid path: expected index, * or quoted key in []");
            var idx = parseInt(path.substring(numStart, i), 10);
            while (i < path.length && /\s/.test(path.charAt(i))) i++;
            if (path.charAt(i) !== "]") throw new Error("Invalid path: missing closing ]");
            i++;
            tokens.push({ type: "index", index: idx });
            continue;
        }

        if (isIdentChar(ch)) {
            var ident = readIdentifier();
            tokens.push({ type: "prop", key: ident });
            continue;
        }

        throw new Error("Invalid path: unexpected character '" + ch + "'");
    }

    return tokens;
}

/**
 * Resolves a path against a DTO and returns all matched values.
 *
 * - Uses tokenizePath() so it supports bracket notation keys (dots/hyphens/etc).
 * - Supports array expansion via [*] and selection via [n].
 * - strictPath: if a property resolves to an array, the next token must be
 *   an index token; otherwise an error is thrown.
 *
 * @param {Object} dto
 * @param {string} path
 * @param {{strictPath?:boolean, arrayRule?:boolean}} options
 * @returns {Array<*>|{value?:*, missing?:boolean, failure?:Object}}
 */
function resolvePath(dto, path, options) {
    if (typeof path !== "string") return [];
    options = options || {};

    var tokens = tokenizePath(path);
    if (options.arrayRule === true) {
        return resolveArrayPath(dto, path, tokens, options.strictPath === true);
    }

    var values = [dto];

    for (var t = 0; t < tokens.length; t++) {
        var tok = tokens[t];
        var nextValues = [];

        for (var j = 0; j < values.length; j++) {
            var obj = values[j];
            if (obj === null || obj === undefined) continue;

            if (tok.type === "prop") {
                if (typeof obj !== "object") continue;

                var val = obj[tok.key];

                if (options.strictPath === true && Array.isArray(val)) {
                    var nextTok = tokens[t + 1];
                    if (!nextTok || nextTok.type !== "index") {
                        throw new Error(
                            "Invalid path '" + path + "': segment '" + tok.key + "' is an array but no [*] or [n] was specified."
                        );
                    }
                }

                if (val !== undefined) nextValues.push(val);
                continue;
            }

            if (tok.type === "index") {
                if (!Array.isArray(obj)) continue;

                if (tok.index === "*") {
                    nextValues = nextValues.concat(obj);
                } else {
                    if (obj.length > tok.index) {
                        var item = obj[tok.index];
                        if (item !== undefined) nextValues.push(item);
                    }
                }
                continue;
            }
        }

        values = nextValues;
    }

    return values;
}

/**
 * Resolves one array or collects all values selected by wildcard tokens.
 * Tracks missing branches separately from empty expansions and incompatible data.
 */
function resolveArrayPath(dto, path, tokens, strictPath) {
    var values = [dto];
    var hasWildcard = false;
    var missing = false;
    var pathLabel = "Invalid path '" + path + "': ";

    function incompatible(code, message) {
        var error = new Error(pathLabel + message);
        return {
            failure: { code: code, error: error.message, context: { error: error, reason: "pathResolveException" } }
        };
    }

    if (tokens.length === 0) throw new Error(pathLabel + "expected a path segment.");

    for (var t = 0; t < tokens.length; t++) {
        var token = tokens[t];
        var wildcard = token.type === "index" && token.index === "*";
        var nextValues = [];
        hasWildcard = hasWildcard || wildcard;

        for (var j = 0; j < values.length; j++) {
            var current = values[j];
            if (token.type === "prop") {
                if (current === null || typeof current !== "object" || Array.isArray(current)) {
                    return incompatible("array.type", "expected an object before property '" + token.key + "'.");
                }
                if (!Object.prototype.hasOwnProperty.call(current, token.key)) {
                    missing = true;
                    continue;
                }

                var value = current[token.key];
                var nextToken = tokens[t + 1];
                if (strictPath && Array.isArray(value) && nextToken && nextToken.type !== "index") {
                    throw new Error(pathLabel + "segment '" + token.key + "' is an array but no [*] or [n] was specified.");
                }
                nextValues.push(value);
                continue;
            }

            if (!Array.isArray(current)) {
                return incompatible("array.type", "expected an array before [" + token.index + "].");
            }
            if (!wildcard && token.index >= current.length) {
                missing = true;
                continue;
            }

            var start = wildcard ? 0 : token.index;
            var end = wildcard ? current.length : start + 1;
            for (var i = start; i < end; i++) {
                if (!Object.prototype.hasOwnProperty.call(current, i)) {
                    return incompatible("array.sparse", "sparse array at index " + i + ".");
                }
                nextValues.push(current[i]);
            }
        }

        values = nextValues;
    }

    return { value: hasWildcard ? values : values[0], missing: missing };
}

/**
 * Resolves multiple fields and joins them by index.
 *
 * Typical use: join port + port_end into "4609-4615".
 *
 * @param {Object} dto
 * @param {Array<string>} fields
 * @param {string} separator
 * @returns {Array<string>}
 */
function resolveJoinedValue(dto, fields, separator) {
    var allValues = [];
    var maxLength = 0;

    // Resolve all source fields first so indexed values can be joined row-wise.
    for (var i = 0; i < fields.length; i++) {
        var resolved = resolvePath(dto, fields[i]);
        allValues.push(resolved);
        if (resolved.length > maxLength) {
            maxLength = resolved.length;
        }
    }

    var result = [];

    for (var ii = 0; ii < maxLength; ii++) {
        var parts = [];
        var validPartCount = 0;

        for (var j = 0; j < allValues.length; j++) {
            var arr = allValues[j];
            var part = (arr && arr.length > ii) ? arr[ii] : null;

            if (part !== null && part !== undefined && part !== "") {
                validPartCount++;
                parts.push(part);
            } else {
                parts.push("");
            }
        }

        if (validPartCount === fields.length) {
            result.push(parts.join(separator || "-"));
        } else if (validPartCount === 1 && parts.length === 1) {
            result.push(parts[0]);
        } else if (validPartCount === 1 && parts.length > 1) {
            for (var k = 0; k < parts.length; k++) {
                if (parts[k] !== "") {
                    result.push(parts[k]);
                    break;
                }
            }
        }
    }

    return result;
}

// ============================================================================
// Allowed Values Helpers + Type-derived Enforcement
// ============================================================================

/**
 * Normalizes allowedValues entries by converting numeric strings to numbers and
 * range strings to compact range notation (e.g. "80 - 443" -> "80-443").
 *
 * @param {*} list
 * @returns {*}
 */
function normalizeAllowedValues(list) {
    if (!Array.isArray(list)) return list;

    var out = [];
    for (var i = 0; i < list.length; i++) {
        var v = list[i];

        if (typeof v === "number") {
            out.push(v);
            continue;
        }

        if (typeof v === "string") {
            var s = v.trim();

            if (/^-?\d+(\.\d+)?\s*-\s*-?\d+(\.\d+)?$/.test(s)) {
                out.push(s.replace(/\s+/g, ""));
                continue;
            }

            if (/^-?\d+(\.\d+)?$/.test(s)) {
                out.push(parseFloat(s));
                continue;
            }

            out.push(v);
            continue;
        }

        out.push(v);
    }

    return out;
}

/**
 * Normalizes allowedValues based on schema.type.
 *
 * @param {*} list
 * @param {Object} schema
 * @returns {*}
 */
function normalizeAllowedValuesByType(list, schema) {
    if (!Array.isArray(list)) return list;

    var type = schema && schema.type;

    if (type === "string") {
        var outS = [];
        for (var i = 0; i < list.length; i++) {
            if (typeof list[i] !== "string") outS.push(String(list[i]));
            else outS.push(list[i]);
        }
        return outS;
    }

    if (type === "number") {
        return normalizeAllowedValues(list);
    }

    return list;
}

/**
 * Checks whether a string is contained in a list of strings.
 *
 * @param {string} value
 * @param {Array<string>} list
 * @param {boolean} ignoreCase
 * @returns {boolean}
 */
function isStringInValueList(value, list, ignoreCase) {
    var candidate = ignoreCase ? value.toLowerCase() : value;

    for (var i = 0; i < list.length; i++) {
        var expected = ignoreCase ? list[i].toLowerCase() : list[i];
        if (candidate === expected) return true;
    }

    return false;
}

/**
 * Validates a string-list option such as allowedValues or notAllowedValues.
 *
 * @param {*} list
 * @param {string} optionName
 * @returns {{ok:boolean, msg?:string}}
 */
function assertStringValueListType(list, optionName) {
    if (!Array.isArray(list)) {
        return { ok: false, msg: optionName + " must be an array" };
    }

    for (var i = 0; i < list.length; i++) {
        if (typeof list[i] !== "string") {
            return { ok: false, msg: optionName + " for type:string must contain only strings" };
        }
    }

    return { ok: true };
}

/**
 * Validates that allowedValues has a valid type/shape according to schema.type.
 *
 * @param {Object} schema
 * @param {*} configuredValues Optional resolved allowedValues value.
 * @param {string} optionName Optional option name used in validation messages.
 * @returns {{ok:boolean, msg?:string}}
 */
function assertAllowedValuesType(schema, configuredValues, optionName) {
    var values = (arguments.length >= 2) ? configuredValues : (schema && schema.allowedValues);
    var name = optionName || "allowedValues";

    if (!schema || values === null || values === undefined) return { ok: true };

    if (!Array.isArray(values)) {
        return { ok: false, msg: name + " must be an array" };
    }

    if (schema.type === "number") {
        var list = values;
        for (var i = 0; i < list.length; i++) {
            var v = list[i];
            if (typeof v === "number") continue;

            if (typeof v === "string") {
                var s = v.trim();
                if (/^-?\d+(\.\d+)?$/.test(s)) continue;
                if (/^-?\d+(\.\d+)?\s*-\s*-?\d+(\.\d+)?$/.test(s)) continue;
            }

            return { ok: false, msg: name + " for type:number must contain only numbers or range strings" };
        }
        return { ok: true };
    }

    if (schema.type === "string") {
        return assertStringValueListType(values, name);
    }

    if (schema.type === "boolean" || schema.type === "date") {
        return { ok: false, msg: name + " is not supported for type:" + schema.type };
    }

    return { ok: true };
}

// ============================================================================
// Core allowedValues evaluation (legacy helper)
// ============================================================================

/**
 * Checks whether a value is allowed by an allowed list of numbers and/or inclusive ranges.
 *
 * @param {*} valueString
 * @param {Array<string|number>} allowedList
 * @param {Object} schema
 * @returns {boolean}
 */
function isAllowedValue(valueString, allowedList, schema) {
    if (!Array.isArray(allowedList)) return false;

    var isStringList = typeof allowedList[0] === "string";

    if (typeof valueString === "string") {
        if (isStringList) {
            for (var i = 0; i < allowedList.length; i++) {
                if (valueString === allowedList[i]) return true;
            }
            return false;
        }

        if (valueString.indexOf("-") !== -1 && !isStringList) return false;

        var parsed = parseFloat(valueString);
        if (!isNaN(parsed)) {
            for (var j = 0; j < allowedList.length; j++) {
                if (parsed === allowedList[j]) return true;
            }
        }
        return false;
    }

    if (typeof valueString !== "number") {
        if (!/^-?\d+(\.\d+)?$/.test(valueString)) return false;
        valueString = parseFloat(valueString);
    }

    for (var k = 0; k < allowedList.length; k++) {
        var range = allowedList[k];
        if (typeof range === "string" && range.indexOf("-") !== -1) {
            var parts = range.split("-");
            var min = parseFloat(parts[0]);
            var max = parseFloat(parts[1]);
            if (valueString >= min && valueString <= max) return true;
        } else if (typeof range === "number" && valueString === range) {
            return true;
        }
    }

    return false;
}

/**
 * Alias for isAllowedValue.
 *
 * @param {*} valueString
 * @param {Array<string|number>} allowedList
 * @param {Object} schema
 * @returns {boolean}
 */
function isValueInRangeList(valueString, allowedList, schema) {
    return isAllowedValue(valueString, allowedList, schema);
}

// ============================================================================
// Range/Coverage logic (inclusive ranges)
// ============================================================================

/**
 * Checks if a string is a number range like "80-443".
 *
 * @param {*} s
 * @returns {boolean}
 */
function isNumberRangeString(s) {
    if (typeof s !== "string") return false;
    s = s.trim();
    return /^\d+(\.\d+)?\s*-\s*\d+(\.\d+)?$/.test(s);
}

/**
 * Parses a numeric range string into {min,max}.
 *
 * @param {string} s
 * @returns {{min:number,max:number}|null}
 */
function parseRangeString(s) {
    var cleaned = s.replace(/\s+/g, "");
    var parts = cleaned.split("-");
    if (parts.length !== 2) return null;
    if (!/^\d+(\.\d+)?$/.test(parts[0]) || !/^\d+(\.\d+)?$/.test(parts[1])) return null;

    var a = parseFloat(parts[0]);
    var b = parseFloat(parts[1]);
    if (isNaN(a) || isNaN(b)) return null;
    if (a > b) { var t = a; a = b; b = t; }
    return { min: a, max: b };
}

/**
 * @param {*} n
 * @returns {boolean}
 */
function isIntegerLikeNumber(n) {
    return typeof n === "number" && isFinite(n) && (n % 1 === 0);
}

/**
 * Checks whether a numeric allowedValues token represents only integer values.
 *
 * @param {*} token
 * @returns {boolean}
 */
function looksIntegerLikeRangeToken(token) {
    if (typeof token === "number") return isIntegerLikeNumber(token);
    if (typeof token !== "string") return false;

    var s = token.replace(/\s+/g, "");
    if (s.indexOf(".") !== -1) return false;

    if (/^\d+$/.test(s)) return true;
    if (/^\d+-\d+$/.test(s)) return true;

    return false;
}

/**
 * Infers integer-mode if allowedValues contain only integer-like tokens.
 *
 * @param {Array<*>} allowedValues
 * @param {*} value
 * @returns {boolean}
 */
function inferIntegerMode(allowedValues, value) {
    if (typeof value === "string" && value.indexOf(".") !== -1) return false;
    if (!Array.isArray(allowedValues)) return false;

    for (var i = 0; i < allowedValues.length; i++) {
        if (!looksIntegerLikeRangeToken(allowedValues[i])) return false;
    }
    return true;
}

/**
 * Parses allowedValues into numeric intervals and merges them.
 *
 * @param {Array<*>} allowedValues
 * @param {boolean} integerMode
 * @returns {Array<{min:number,max:number}>}
 */
function parseAllowedIntervals(allowedValues, integerMode) {
    var intervals = [];
    if (!Array.isArray(allowedValues)) return intervals;

    for (var i = 0; i < allowedValues.length; i++) {
        var v = allowedValues[i];

        if (typeof v === "number") {
            intervals.push({ min: v, max: v });
            continue;
        }

        if (typeof v === "string") {
            var s = v.replace(/\s+/g, "");

            if (s.indexOf("-") !== -1) {
                var r = parseRangeString(s);
                if (r) {
                    intervals.push({ min: r.min, max: r.max });
                    continue;
                }
            }

            if (/^\d+(\.\d+)?$/.test(s)) {
                var n = parseFloat(s);
                if (!isNaN(n)) intervals.push({ min: n, max: n });
                continue;
            }
        }
    }

    return mergeIntervals(intervals, integerMode === true);
}

/**
 * Merges overlapping/touching intervals.
 *
 * @param {Array<{min:number,max:number}>} intervals
 * @param {boolean} integerMode
 * @returns {Array<{min:number,max:number}>}
 */
function mergeIntervals(intervals, integerMode) {
    if (!intervals || intervals.length === 0) return [];

    // Sort before merging so coverage checks can scan intervals from left to right.
    intervals.sort(function (a, b) {
        if (a.min < b.min) return -1;
        if (a.min > b.min) return 1;
        if (a.max < b.max) return -1;
        if (a.max > b.max) return 1;
        return 0;
    });

    var merged = [{ min: intervals[0].min, max: intervals[0].max }];

    for (var i = 1; i < intervals.length; i++) {
        var cur = intervals[i];
        var last = merged[merged.length - 1];

        var canMerge = integerMode ? (cur.min <= last.max + 1) : (cur.min <= last.max);

        if (canMerge) {
            if (cur.max > last.max) last.max = cur.max;
        } else {
            merged.push({ min: cur.min, max: cur.max });
        }
    }

    return merged;
}

/**
 * Checks whether a point is covered by one of the inclusive intervals.
 *
 * @param {number} x
 * @param {Array<{min:number,max:number}>} intervals
 * @returns {boolean}
 */
function isPointCovered(x, intervals) {
    for (var i = 0; i < intervals.length; i++) {
        if (x >= intervals[i].min && x <= intervals[i].max) return true;
    }
    return false;
}

/**
 * Checks whether every value in an inclusive range is covered by the intervals.
 *
 * @param {number} a
 * @param {number} b
 * @param {Array<{min:number,max:number}>} intervals
 * @param {boolean} integerMode
 * @returns {boolean}
 */
function isRangeFullyCovered(a, b, intervals, integerMode) {
    if (a > b) { var t = a; a = b; b = t; }

    var pos = a;

    // Walk merged intervals in order and fail as soon as a gap before b is found.
    for (var i = 0; i < intervals.length; i++) {
        var it = intervals[i];

        if (it.max < pos) continue;

        if (it.min > pos) return false;

        pos = it.max;

        if (pos >= b) return true;

        if (integerMode) pos = pos + 1;
    }

    return false;
}

/**
 * Validates that a numeric value or numeric range is fully covered by allowedValues.
 *
 * errorMessage may be a string or a function(ctx).
 *
 * @param {*} value
 * @param {Object} schema
 * @param {Array<*>} allowedValues Resolved allowed values.
 * @param {Object} validationContext Shared DTO/path context.
 * @returns {{valid:boolean, error?:string}}
 */
function validateAllowedValuesCoverage(value, schema, allowedValues, validationContext) {
    /**
     * Creates a successful coverage result.
     *
     * @returns {{valid:boolean}}
     */
    function ok() { return { valid: true }; }

    /**
     * Creates a failed coverage result using the schema's configured message.
     *
     * @param {string} code
     * @param {string} msg
     * @returns {{valid:boolean, error:string}}
     */
    function err(code, msg) {
        return {
            valid: false,
            error: resolveErrorMessage(schema, msg, mergeContext(validationContext, {
                rule: schema,
                schema: schema,
                value: value,
                code: code,
                reason: msg
            }))
        };
    }

    if (!allowedValues || !Array.isArray(allowedValues)) {
        return err("rule.allowedValues.invalid", "allowedValues must be an array");
    }

    allowedValues = normalizeAllowedValues(allowedValues);

    var integerMode = (schema.integerOnly === true) ? true : inferIntegerMode(allowedValues, value);

    var intervals = parseAllowedIntervals(allowedValues, integerMode);
    if (!intervals || intervals.length === 0) {
        return err("number.allowedValues.invalid", "allowedValues is empty or invalid");
    }

    if (typeof value === "string" && isNumberRangeString(value)) {
        var r = parseRangeString(value);
        if (!r) return err("number.range.format", "Invalid range format");

        if (!isRangeFullyCovered(r.min, r.max, intervals, integerMode)) {
            return err("number.allowedValues", "Range is not fully covered by allowedValues");
        }
        return ok();
    }

    var num = value;
    if (typeof num !== "number") {
        if (typeof num !== "string" || !/^\d+(\.\d+)?$/.test(num)) return err("number.format", "Value is not a valid number format");
        num = parseFloat(num);
        if (isNaN(num)) return err("number.type", "Value is not a number");
    }

    if (!isPointCovered(num, intervals)) {
        return err("number.allowedValues", "Value is not covered by allowedValues");
    }

    return ok();
}

// ============================================================================
// Validators
// ============================================================================

/**
 * Validates a string value against schema constraints.
 *
 * errorMessage may be a string or a function(ctx).
 *
 * @param {*} value
 * @param {Object} schema
 * @param {Object} validationContext Shared DTO/path context.
 * @returns {{valid:boolean, error?:string}}
 */
function validateString(value, schema, validationContext) {
    /**
     * Builds a RegExp from either a RegExp object or a string pattern.
     *
     * @param {RegExp|string} input
     * @param {string} flags
     * @returns {RegExp}
     */
    function extractPattern(input, flags) {
        if (input instanceof RegExp) {
            return new RegExp(input.source, flags || input.flags || "");
        } else {
            return new RegExp(input, flags || "");
        }
    }

    /**
     * Creates a failed string-validation result using the schema's configured message.
     *
     * @param {string} code
     * @param {string} message
     * @param {Object} extraCtx
     * @returns {{valid:boolean, error:string}}
     */
    function error(code, message, extraCtx) {
        var ctx = mergeContext(validationContext, {
            rule: schema,
            schema: schema,
            value: value,
            code: code,
            reason: message
        });

        return {
            valid: false,
            error: resolveErrorMessage(schema, message, mergeContext(ctx, extraCtx))
        };
    }

    if (schema.allowed && !schema.anyOf) {
        schema.anyOf = [];
        for (var i = 0; i < schema.allowed.length; i++) {
            schema.anyOf.push({ "const": schema.allowed[i] });
        }
    }

    if (value === null || value === "") {
        if (schema.nullOrEmpty === true) return { valid: true };
        return error("string.empty", "Value is null or empty");
    }

    if (typeof value !== "string") {
        return error("string.type", "Value is not a string");
    }

    if (schema.trim) value = value.trim();

    if (schema.minLength && value.length < schema.minLength) return error("string.minLength", "Value is shorter than minLength");
    if (schema.maxLength && value.length > schema.maxLength) return error("string.maxLength", "Value is longer than maxLength");
    if (schema.length !== undefined && value.length !== schema.length) return error("string.length", "Value does not match required length");

    if (schema.regex) {
        var regexFlags = schema.ignoreCase ? "i" : "";
        var pattern = extractPattern(schema.regex, regexFlags);
        if (!pattern.test(value)) return error("string.regex", "Value does not match regex");
    }

    if (schema.eq !== undefined) {
        if (schema.ignoreCase && typeof schema.eq === "string") {
            if (value.toLowerCase() !== schema.eq.toLowerCase()) return error("string.eq", "Value does not equal expected string (case-insensitive)");
        } else {
            if (value !== schema.eq) return error("string.eq", "Value does not equal expected string");
        }
    }

    if (schema.neq !== undefined) {
        if (schema.ignoreCase && typeof schema.neq === "string") {
            if (value.toLowerCase() === schema.neq.toLowerCase()) return error("string.neq", "Value must not equal disallowed string (case-insensitive)");
        } else {
            if (value === schema.neq) return error("string.neq", "Value must not equal disallowed string");
        }
    }

    if (schema.startsWith !== undefined) {
        var target = schema.ignoreCase ? value.toLowerCase() : value;
        var compare = schema.ignoreCase ? schema.startsWith.toLowerCase() : schema.startsWith;
        if (!target.startsWith(compare)) return error("string.startsWith", "Value does not start with expected string");
    }

    if (schema.endsWith !== undefined) {
        var target2 = schema.ignoreCase ? value.toLowerCase() : value;
        var compare2 = schema.ignoreCase ? schema.endsWith.toLowerCase() : schema.endsWith;
        if (!target2.endsWith(compare2)) return error("string.endsWith", "Value does not end with expected string");
    }

    if (schema.contains !== undefined) {
        var target3 = schema.ignoreCase ? value.toLowerCase() : value;
        var compare3 = schema.ignoreCase ? schema.contains.toLowerCase() : schema.contains;
        if (target3.indexOf(compare3) === -1) return error("string.contains", "Value does not contain expected substring");
    }

    if (schema.notContains !== undefined) {
        var target4 = schema.ignoreCase ? value.toLowerCase() : value;
        var compare4 = schema.ignoreCase ? schema.notContains.toLowerCase() : schema.notContains;
        if (target4.indexOf(compare4) !== -1) return error("string.notContains", "Value must not contain disallowed substring");
    }

    if (schema.anyOf) {
        var match = false;
        for (var j = 0; j < schema.anyOf.length; j++) {
            var cond = schema.anyOf[j];
            if (cond.const !== undefined) {
                if (schema.ignoreCase && typeof cond.const === "string") {
                    if (value.toLowerCase() === cond.const.toLowerCase()) { match = true; break; }
                } else {
                    if (value === cond.const) { match = true; break; }
                }
            }
            if (cond.regex) {
                var flags = schema.ignoreCase ? "i" : "";
                var rx = extractPattern(cond.regex, flags);
                if (rx.test(value)) { match = true; break; }
            }
            if (cond.type === "string") { match = true; break; }
        }
        if (!match) return error("string.anyOf", "Value does not match anyOf conditions");
    }

    if (schema.allowedValues) {
        var allowedResolution = resolveRuleOption(schema, "allowedValues", mergeContext(validationContext, {
            value: value
        }));

        if (!allowedResolution.ok) {
            var allowedProviderError = allowedResolution.error;
            return error(
                "rule.allowedValues.providerException",
                "allowedValues provider failed: " + (allowedProviderError && allowedProviderError.message ? allowedProviderError.message : String(allowedProviderError)),
                { option: "allowedValues", error: allowedProviderError }
            );
        }

        var allowedValues = allowedResolution.value;
        if (allowedValues === null || allowedValues === undefined) {
            allowedValues = null;
        }

        var chk = assertAllowedValuesType(schema, allowedValues);
        if (!chk.ok) return error("rule.allowedValues.invalid", chk.msg);

        if (allowedValues !== null) {
            allowedValues = normalizeAllowedValuesByType(allowedValues, schema);

            if (!isStringInValueList(value, allowedValues, schema.ignoreCase === true)) {
                return error("string.allowedValues", "Value is not in allowedValues");
            }
        }
    }

    if (schema.notAllowedValues) {
        var notAllowedResolution = resolveRuleOption(schema, "notAllowedValues", mergeContext(validationContext, {
            value: value
        }));

        if (!notAllowedResolution.ok) {
            var notAllowedProviderError = notAllowedResolution.error;
            return error(
                "rule.notAllowedValues.providerException",
                "notAllowedValues provider failed: " + (notAllowedProviderError && notAllowedProviderError.message ? notAllowedProviderError.message : String(notAllowedProviderError)),
                { option: "notAllowedValues", error: notAllowedProviderError }
            );
        }

        var notAllowedValues = notAllowedResolution.value;
        if (notAllowedValues !== null && notAllowedValues !== undefined) {
            var notAllowedCheck = assertStringValueListType(notAllowedValues, "notAllowedValues");
            if (!notAllowedCheck.ok) return error("rule.notAllowedValues.invalid", notAllowedCheck.msg);

            if (isStringInValueList(value, notAllowedValues, schema.ignoreCase === true)) {
                return error("string.notAllowedValues", "Value is in notAllowedValues");
            }
        }
    }

    return { valid: true };
}

/**
 * Validates a numeric value (supports optional range input when configured).
 *
 * errorMessage may be a string or a function(ctx).
 *
 * @param {*} value
 * @param {Object} schema
 * @param {Object} validationContext Shared DTO/path context.
 * @returns {{valid:boolean, error?:string}}
 */
function validateNumber(value, schema, validationContext) {
    /**
     * Creates a failed number-validation result using the schema's configured message.
     *
     * @param {string} code
     * @param {string} message
     * @param {Object} extraCtx
     * @returns {{valid:boolean, error:string}}
     */
    function error(code, message, extraCtx) {
        var ctx = mergeContext(validationContext, {
            rule: schema,
            schema: schema,
            value: value,
            code: code,
            reason: message
        });

        return {
            valid: false,
            error: resolveErrorMessage(schema, message, mergeContext(ctx, extraCtx))
        };
    }

    /**
     * Resolves allowedValues and converts provider failures to validation errors.
     *
     * @returns {{valid:boolean,value?:*}}
     */
    function resolveAllowedValues() {
        var resolution = resolveRuleOption(schema, "allowedValues", mergeContext(validationContext, {
            value: value
        }));

        if (!resolution.ok) {
            var providerError = resolution.error;
            return error(
                "rule.allowedValues.providerException",
                "allowedValues provider failed: " + (providerError && providerError.message ? providerError.message : String(providerError)),
                { option: "allowedValues", error: providerError }
            );
        }

        return { valid: true, value: resolution.value };
    }

    if (value === null || value === "") {
        if (schema.nullOrEmpty === true) return { valid: true };
        return error("number.empty", "Value is null or empty");
    }

    var allowRange = (schema.allowRangeInput === true) ||
        (schema.join && typeof value === "string" && isNumberRangeString(value));

    // Range input is validated as coverage against allowedValues, not as one scalar number.
    if (allowRange && typeof value === "string" && isNumberRangeString(value)) {
        if (!schema.allowedValues) return error("number.range.allowedValuesRequired", "Range input requires allowedValues");

        if (schema.gt !== undefined || schema.gte !== undefined || schema.lt !== undefined || schema.lte !== undefined ||
            schema.min !== undefined || schema.max !== undefined || schema.eq !== undefined || schema.neq !== undefined ||
            schema.multipleOf !== undefined) {
            return error("number.range.comparisonConflict", "Range input cannot be combined with numeric comparisons (gt/lt/min/max/eq/neq/multipleOf)");
        }

        var rangeAllowedResolution = resolveAllowedValues();
        if (!rangeAllowedResolution.valid) return rangeAllowedResolution;

        var rangeAllowedValues = rangeAllowedResolution.value;
        if (rangeAllowedValues === null || rangeAllowedValues === undefined) {
            return error("number.range.allowedValuesRequired", "Range input requires allowedValues");
        }

        var chkR = assertAllowedValuesType(schema, rangeAllowedValues);
        if (!chkR.ok) return error("rule.allowedValues.invalid", chkR.msg);

        rangeAllowedValues = normalizeAllowedValuesByType(rangeAllowedValues, schema);

        return validateAllowedValuesCoverage(value, schema, rangeAllowedValues, validationContext);
    }

    if (typeof value !== "number") {
        if (typeof value !== "string" || !/^\d+(\.\d+)?$/.test(value)) {
            return error("number.format", "Value is not a valid number format");
        }
        var parsed = parseFloat(value);
        if (isNaN(parsed)) return error("number.type", "Value is not a number");
        value = parsed;
    }

    if (schema.integerOnly === true && value % 1 !== 0) return error("number.integerOnly", "Value must be an integer");

    if (schema.between && schema.between.length === 2) {
        schema.min = parseFloat(schema.between[0]);
        schema.max = parseFloat(schema.between[1]);
    }

    if (schema.min !== undefined && value < parseFloat(schema.min)) return error("number.min", "Value is less than min");
    if (schema.max !== undefined && value > parseFloat(schema.max)) return error("number.max", "Value is greater than max");
    if (schema.gt !== undefined && !(value > parseFloat(schema.gt))) return error("number.gt", "Value must be greater than gt");
    if (schema.gte !== undefined && !(value >= parseFloat(schema.gte))) return error("number.gte", "Value must be greater or equal to gte");
    if (schema.lt !== undefined && !(value < parseFloat(schema.lt))) return error("number.lt", "Value must be less than lt");
    if (schema.lte !== undefined && !(value <= parseFloat(schema.lte))) return error("number.lte", "Value must be less or equal to lte");
    if (schema.eq !== undefined && value !== parseFloat(schema.eq)) return error("number.eq", "Value must equal eq");
    if (schema.neq !== undefined && value === parseFloat(schema.neq)) return error("number.neq", "Value must not equal neq");
    if (schema.multipleOf !== undefined && value % parseFloat(schema.multipleOf) !== 0) return error("number.multipleOf", "Value must be a multipleOf " + schema.multipleOf);

    if (schema.allowedValues) {
        var allowedResolution = resolveAllowedValues();
        if (!allowedResolution.valid) return allowedResolution;

        var allowedValues = allowedResolution.value;
        if (allowedValues === null || allowedValues === undefined) {
            allowedValues = null;
        }

        var chk = assertAllowedValuesType(schema, allowedValues);
        if (!chk.ok) return error("rule.allowedValues.invalid", chk.msg);

        if (allowedValues !== null) {
            allowedValues = normalizeAllowedValuesByType(allowedValues, schema);

            var res = validateAllowedValuesCoverage(value, schema, allowedValues, validationContext);
            if (!res.valid) return { valid: false, error: res.error };
        }
    }

    if (schema.notAllowedValues) {
        var notAllowedResolution = resolveRuleOption(schema, "notAllowedValues", mergeContext(validationContext, {
            value: value
        }));

        if (!notAllowedResolution.ok) {
            var notAllowedProviderError = notAllowedResolution.error;
            return error(
                "rule.notAllowedValues.providerException",
                "notAllowedValues provider failed: " + (notAllowedProviderError && notAllowedProviderError.message ? notAllowedProviderError.message : String(notAllowedProviderError)),
                { option: "notAllowedValues", error: notAllowedProviderError }
            );
        }

        var notAllowedValues = notAllowedResolution.value;
        if (notAllowedValues !== null && notAllowedValues !== undefined) {
            var notAllowedCheck = assertAllowedValuesType(schema, notAllowedValues, "notAllowedValues");
            if (!notAllowedCheck.ok) return error("rule.notAllowedValues.invalid", notAllowedCheck.msg);

            notAllowedValues = normalizeAllowedValues(notAllowedValues);
            if (isValueInRangeList(value, notAllowedValues, schema)) {
                return error("number.notAllowedValues", "Value is in notAllowedValues");
            }
        }
    }

    return { valid: true };
}

/**
 * Validates a boolean value.
 *
 * errorMessage may be a string or a function(ctx).
 *
 * @param {*} value
 * @param {Object} schema
 * @returns {{valid:boolean, error?:string}}
 */
function validateBoolean(value, schema) {
    /**
     * Creates a failed boolean-validation result using the schema's configured message.
     *
     * @param {string} code
     * @param {string} message
     * @returns {{valid:boolean, error:string}}
     */
    function error(code, message) {
        return {
            valid: false,
            error: resolveErrorMessage(schema, message, {
                rule: schema,
                schema: schema,
                value: value,
                code: code,
                reason: message
            })
        };
    }

    if (typeof value === "string") {
        var v = value.toLowerCase();
        if (v === "true" || v === "1") value = true;
        else if (v === "false" || v === "0") value = false;
        else return error("boolean.format", "Invalid boolean string");
    }

    if (typeof value === "number") {
        if (value === 1) value = true;
        else if (value === 0) value = false;
        else return error("boolean.format", "Invalid numeric boolean");
    }

    if (typeof value !== "boolean") return error("boolean.type", "Value is not a boolean");

    if (schema.eq !== undefined && value !== schema.eq) return error("boolean.eq", "Boolean does not match expected value");
    if (schema.neq !== undefined && value === schema.neq) return error("boolean.neq", "Boolean must not match disallowed value");

    return { valid: true };
}

/**
 * Validates a date input.
 *
 * errorMessage may be a string or a function(ctx).
 *
 * @param {*} value
 * @param {Object} schema
 * @returns {{valid:boolean, error?:string}}
 */
function validateDate(value, schema) {
    /**
     * Creates a failed date-validation result using the schema's configured message.
     *
     * @param {string} code
     * @param {string} message
     * @returns {{valid:boolean, error:string}}
     */
    function error(code, message) {
        return {
            valid: false,
            error: resolveErrorMessage(schema, message, {
                rule: schema,
                schema: schema,
                value: value,
                code: code,
                reason: message
            })
        };
    }

    if (value === null || value === "") {
        if (schema.nullOrEmpty === true) return { valid: true };
        return error("date.empty", "Date value is null or empty");
    }

    var dateObj = null;

    if (Object.prototype.toString.call(value) === "[object Date]") {
        dateObj = value;
    } else if (typeof value === "string") {
        var parsedDate = new Date(value);
        if (isNaN(parsedDate.getTime())) return error("date.format", "Invalid date string");
        dateObj = parsedDate;
    } else {
        return error("date.type", "Unsupported date format");
    }

    var now = new Date();
    var refDate = null;

    if (schema.referenceDate) {
        if (Object.prototype.toString.call(schema.referenceDate) === "[object Date]") {
            refDate = schema.referenceDate;
        } else if (typeof schema.referenceDate === "string") {
            var refParsed = new Date(schema.referenceDate);
            if (!isNaN(refParsed.getTime())) refDate = refParsed;
        }
    }

    var compareTo = refDate || now;

    if (typeof schema.offset === "number") {
        var targetTime = compareTo.getTime() + schema.offset * 1000;
        var actualTime = dateObj.getTime();
        var tolerance = typeof schema.offsetTolerance === "number" ? schema.offsetTolerance : 0;
        var delta = Math.abs(actualTime - targetTime);
        if (delta > tolerance) return error("date.offset", "Date is outside of allowed offset tolerance");
    }

    if (schema.eq) {
        var eqDate = null;
        if (Object.prototype.toString.call(schema.eq) === "[object Date]") eqDate = schema.eq;
        else if (typeof schema.eq === "string") {
            var eqParsed = new Date(schema.eq);
            if (!isNaN(eqParsed.getTime())) eqDate = eqParsed;
        }
        if (!eqDate || dateObj.getTime() !== eqDate.getTime()) return error("date.eq", "Date must equal expected value");
    }

    if (schema.min) {
        var minDate = Object.prototype.toString.call(schema.min) === "[object Date]" ? schema.min : new System.getDateFromFormat(schema.min);
        if (isNaN(minDate.getTime()) || dateObj < minDate) return error("date.min", "Date is before minimum allowed");
    }

    if (schema.max) {
        var maxDate = Object.prototype.toString.call(schema.max) === "[object Date]"
            ? new Date(schema.max)
            : new Date(System.getDateFromFormat(schema.max));

        if (isNaN(maxDate.getTime())) return error("date.max.invalid", "Invalid max date");
        if (dateObj > maxDate) return error("date.max", "Date is after maximum allowed");
    }

    if (schema.gt && !(dateObj > compareTo)) return error("date.gt", "Date must be greater than reference");
    if (schema.gte && !(dateObj >= compareTo)) return error("date.gte", "Date must be greater than or equal to reference");
    if (schema.lt && !(dateObj < compareTo)) return error("date.lt", "Date must be less than reference");
    if (schema.lte && !(dateObj <= compareTo)) return error("date.lte", "Date must be less than or equal to reference");

    return { valid: true };
}

/**
 * Returns a validation error if the value is not a dense array of supported primitives.
 */
function getPrimitiveArrayError(value) {
    if (!Array.isArray(value)) return { code: "array.type", error: "Value is not an array" };

    for (var i = 0; i < value.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(value, i)) {
            return { code: "array.sparse", error: "Sparse array at index " + i };
        }

        var item = value[i];
        var type = typeof item;
        if (type !== "string" && type !== "boolean" && !(type === "number" && isFinite(item))) {
            return {
                code: "array.element",
                error: "Array element at index " + i + " must be a string, finite number, or boolean"
            };
        }
    }

    return null;
}

/**
 * Builds a key that preserves strict equality for supported primitive values.
 */
function primitiveArrayKey(value) {
    return typeof value + ":" + value;
}

/**
 * Compares primitive arrays without changing their order or losing multiplicity.
 */
function primitiveArraysEqual(actual, expected, ignoreOrder) {
    if (actual.length !== expected.length) return false;

    var i;
    if (!ignoreOrder) {
        for (i = 0; i < actual.length; i++) {
            if (actual[i] !== expected[i]) return false;
        }
        return true;
    }

    var counts = Object.create(null);
    for (i = 0; i < actual.length; i++) {
        var actualKey = primitiveArrayKey(actual[i]);
        counts[actualKey] = (counts[actualKey] || 0) + 1;
    }
    for (i = 0; i < expected.length; i++) {
        var expectedKey = primitiveArrayKey(expected[i]);
        if (!counts[expectedKey]) return false;
        counts[expectedKey]--;
    }
    return true;
}

/**
 * Validates a resolved collection against all configured array constraints.
 * Returns the first failure or null when the collection satisfies the rule.
 */
function validateArray(value, schema, validationContext) {
    function error(code, message, context) {
        return { code: code, error: message, context: context };
    }

    function checkValueList(option) {
        if (!schema[option]) return null;

        var resolution = resolveRuleOption(schema, option, mergeContext(validationContext, { value: value }));
        if (!resolution.ok) {
            var providerError = resolution.error;
            return error(
                "rule." + option + ".providerException",
                option + " provider failed: " + (providerError && providerError.message ? providerError.message : String(providerError)),
                { option: option, error: providerError }
            );
        }

        var list = resolution.value;
        if (list === null || list === undefined) return null;

        var invalidList = getPrimitiveArrayError(list);
        if (invalidList) {
            return error("rule." + option + ".invalid", option + " must be a primitive array. " + invalidList.error, { option: option });
        }

        if (option === "allowedValues") {
            var allAllowed = Array.prototype.every.call(value, function (item) {
                return Array.prototype.indexOf.call(list, item) !== -1;
            });
            if (!allAllowed) return error("array.allowedValues", "Array contains an element outside allowedValues");
        } else if (Array.prototype.some.call(list, isPresent)) {
            return error("array.notAllowedValues", "Array contains an element in notAllowedValues");
        }

        return null;
    }

    function isPresent(item) {
        return Array.prototype.indexOf.call(value, item) !== -1;
    }

    var invalid = getPrimitiveArrayError(value);
    if (invalid) return invalid;

    if (schema.length !== undefined && value.length !== schema.length) return error("array.length", "Array does not match required length");
    if (schema.minLength !== undefined && value.length < schema.minLength) return error("array.minLength", "Array is shorter than minLength");
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return error("array.maxLength", "Array is longer than maxLength");

    if (schema.unique === true) {
        var seen = Object.create(null);
        for (var i = 0; i < value.length; i++) {
            var key = primitiveArrayKey(value[i]);
            if (seen[key]) return error("array.unique", "Array contains duplicate elements");
            seen[key] = true;
        }
    }

    var ignoreOrder = schema.ignoreOrder === true;
    if (schema.eq && !primitiveArraysEqual(value, schema.eq, ignoreOrder)) {
        return error("array.eq", "Array does not equal expected array (eq)");
    }
    if (schema.neq && primitiveArraysEqual(value, schema.neq, ignoreOrder)) {
        return error("array.neq", "Array equals forbidden array (neq)");
    }
    if (schema.anyOf && !schema.anyOf.some(function (alternative) {
        return primitiveArraysEqual(value, alternative, ignoreOrder);
    })) {
        return error("array.anyOf", "Array does not match any alternative (anyOf)");
    }

    if (schema.contains && !schema.contains.every(isPresent)) return error("array.contains", "Array is missing a required value (contains)");
    if (schema.notContains && schema.notContains.some(isPresent)) return error("array.notContains", "Array contains a forbidden value (notContains)");
    return checkValueList("allowedValues") || checkValueList("notAllowedValues");
}

/**
 * Dispatches validation based on schema.type.
 *
 * @param {*} value
 * @param {Object} schema
 * @param {Object} validationContext Shared DTO/path context.
 * @returns {{valid:boolean, error?:string}}
 */
function validateValueByType(value, schema, validationContext) {
    if (schema.type === "number") return validateNumber(value, schema, validationContext);
    if (schema.type === "string") return validateString(value, schema, validationContext);
    if (schema.type === "boolean") return validateBoolean(value, schema);
    if (schema.type === "date") return validateDate(value, schema);
    return { valid: true };
}

// ============================================================================
// Coercion
// ============================================================================

/**
 * Coerces a value according to schema.type where safe/appropriate.
 *
 * @param {*} value
 * @param {Object} schema
 * @returns {*}
 */
function coerceValueByType(value, schema) {
    if (value === null || value === undefined || value === "") return value;

    if (schema && schema.trim === true && typeof value === "string") {
        value = value.trim();
    }

    if (!schema || !schema.type) return value;

    if (schema.type === "number") {
        if (typeof value === "number") return value;

        if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value)) {
            var parsed = parseFloat(value);
            return isNaN(parsed) ? value : parsed;
        }

        return value;
    }

    return value;
}

// ============================================================================
// Multi-Rule DTO Validation (supports anyMatch/noneMatch per rule)
// ============================================================================

/**
 * Validates a userDTO against a list of rules. Scalar and array rules use userDTO only.
 * Object-compare rules (type:"object") are evaluated against userDTO vs backendDTO.
 *
 * errorMessage and missingMessage may be strings or functions(ctx).
 *
 * @param {Object} userDTO
 * @param {Object} backendDTO
 * @param {Array<Object>} rules
 * @returns {{valid:boolean, errors:Array<string>, warnings:Array<string>}}
 */
function validateDtoMulti(userDTO, backendDTO, rules) {
    var allErrors = [];
    var allWarnings = [];
    var errorEventCount = 0;

    /**
     * Adds a non-empty message once to the target message list.
     *
     * @param {Array<string>} arr
     * @param {*} msg
     * @returns {void}
     */
    function addUnique(arr, msg) {
        if (msg === null || msg === undefined) return;
        msg = String(msg);
        if (arr.indexOf(msg) === -1) arr.push(msg);
    }

    /**
     * Records a validation error while keeping the public error list deduplicated.
     * The separate event counter allows stopOnFailure to detect a failed rule even
     * when that rule produces the same message as an earlier rule.
     *
     * @param {*} msg
     * @returns {void}
     */
    function addError(msg) {
        errorEventCount++;
        addUnique(allErrors, msg);
    }

    /**
     * Creates the shared message context for a policy rule.
     *
     * @param {Object} rule
     * @returns {Object}
     */
    function getRuleBaseContext(rule) {
        return {
            rule: rule,
            schema: rule,
            userDTO: userDTO,
            backendDTO: backendDTO
        };
    }

    /**
     * Adds a resolved error message for a rule.
     *
     * @param {Object} rule
     * @param {string} fallback
     * @param {Object} extraCtx
     * @returns {void}
     */
    function addRuleError(rule, fallback, extraCtx) {
        addError(
            resolveErrorMessage(rule, fallback, mergeContext(getRuleBaseContext(rule), extraCtx))
        );
    }

    /**
     * Adds a resolved warning message for a rule.
     *
     * @param {Object} rule
     * @param {string} fallback
     * @param {Object} extraCtx
     * @returns {void}
     */
    function addRuleWarning(rule, fallback, extraCtx) {
        addUnique(
            allWarnings,
            resolveConfiguredMessage(rule && rule.warningMessage, fallback, mergeContext(getRuleBaseContext(rule), extraCtx))
        );
    }

    /**
     * Applies the rule's onMissing behavior for unresolved paths.
     *
     * @param {Object} rule
     * @param {string} pathsText
     * @returns {void}
     */
    function addMissing(rule, pathsText) {
        var onMissing = (typeof rule.onMissing === "string") ? rule.onMissing : "pass";
        var ctx = mergeContext(getRuleBaseContext(rule), {
            path: pathsText,
            paths: pathsText,
            code: "path.missing",
            reason: "missing"
        });

        if (onMissing === "fail") {
            addError(resolveMissingMessage(rule, "Missing path(s): " + pathsText, ctx));
        } else if (onMissing === "warn") {
            addUnique(allWarnings, resolveWarningMessage(rule, "Missing path(s) (warn): " + pathsText, ctx));
        }
    }

    /**
     * Evaluates all resolved values against one rule, including anyMatch/noneMatch.
     *
     * @param {Object} rule
     * @param {Array<*>} values
     * @param {string} labelForMissing
     * @returns {void}
     */
    function evalValuesAgainstRule(rule, values, labelForMissing) {
        if (!values || values.length === 0) {
            addMissing(rule, labelForMissing);
            return;
        }

        var anyMatch = rule.anyMatch === true;
        var noneMatch = rule.noneMatch === true;

        var validCount = 0;
        var invalidErrors = [];

        // A rule may resolve to many values through wildcards or multiple paths.
        for (var i = 0; i < values.length; i++) {
            var coerced = coerceValueByType(values[i], rule);
            var res = validateValueByType(coerced, rule, mergeContext(getRuleBaseContext(rule), {
                path: labelForMissing,
                paths: labelForMissing
            }));

            if (res.valid) {
                validCount++;
                if (noneMatch) break;
            } else {
                if (res.error) invalidErrors.push(res.error);
            }
        }

        if (noneMatch) {
            if (validCount > 0) {
                addRuleError(rule, "A value matched but none were expected to", {
                    values: values,
                    path: labelForMissing,
                    paths: labelForMissing,
                    code: "rule.noneMatch",
                    reason: "noneMatch"
                });
            }
            return;
        }

        if (anyMatch) {
            if (validCount === 0) {
                addRuleError(rule, invalidErrors[0] || "No value matched but at least one was expected to", {
                    values: values,
                    path: labelForMissing,
                    paths: labelForMissing,
                    code: "rule.anyMatch",
                    reason: "anyMatch"
                });
            }
            return;
        }

        for (var e = 0; e < invalidErrors.length; e++) {
            addError(invalidErrors[e]);
        }
    }

    /**
     * Evaluates the resolved array, applying missing policy to incomplete projections.
     */
    function evalArrayAgainstRule(rule, resolved) {
        var pathContext = { path: rule.path, paths: rule.path };
        var failure = resolved.failure;
        if (!failure && resolved.missing) {
            // Incompatible values still fail when another projection branch is missing.
            failure = resolved.value === undefined ? null : getPrimitiveArrayError(resolved.value);
            if (!failure) {
                addMissing(rule, rule.path);
                return;
            }
        } else if (!failure) {
            failure = validateArray(resolved.value, rule, mergeContext(getRuleBaseContext(rule), pathContext));
        }

        if (failure) {
            var context = mergeContext(pathContext, {
                value: resolved.value,
                code: failure.code,
                reason: failure.error
            });
            addRuleError(rule, failure.error, mergeContext(context, failure.context));
        }
    }

    /**
     * Evaluates one policy rule.
     *
     * @param {Object} rule
     * @returns {void}
     */
    function evaluateRule(rule) {
        var strict = rule.strictPath === true;

        // Object rules compare selected userDTO values against backendDTO values.
        if (rule && rule.type === "object") {
            try {
                var objRes = validateObjectPair(rule, userDTO, backendDTO);
                if (!objRes || objRes.valid !== true) {
                    addRuleError(rule, (objRes && objRes.error) || "Object compare failed", {
                        code: "object.compare",
                        reason: "objectCompare"
                    });
                }
            } catch (eObj) {
                addRuleError(rule, eObj.message, {
                    error: eObj,
                    code: "object.compareException",
                    reason: "objectCompareException"
                });
            }
            return;
        }

        // Joined paths are resolved together, for example portStart + portEnd.
        if (rule.join && Array.isArray(rule.path)) {
            var joinedValues = [];
            try {
                joinedValues = resolveJoinedValue(userDTO, rule.path, rule.join);
            } catch (eJoin) {
                addRuleError(rule, eJoin.message, {
                    error: eJoin,
                    path: rule.path,
                    paths: rule.path,
                    code: "path.joinResolve",
                    reason: "joinResolveException"
                });
                return;
            }

            evalValuesAgainstRule(rule, joinedValues, rule.path.join(", "));
            return;
        }

        // Multiple paths without join are flattened and evaluated as one value set.
        if (Array.isArray(rule.path)) {
            var flat = [];
            var hadAny = false;

            for (var p = 0; p < rule.path.length; p++) {
                var onePath = rule.path[p];
                var resolved = [];

                try {
                    resolved = resolvePath(userDTO, onePath, { strictPath: strict });
                } catch (ePath) {
                    addRuleError(rule, ePath.message, {
                        error: ePath,
                        path: onePath,
                        paths: rule.path,
                        code: "path.resolve",
                        reason: "pathResolveException"
                    });
                    continue;
                }

                if (resolved && resolved.length > 0) hadAny = true;
                for (var x = 0; x < resolved.length; x++) flat.push(resolved[x]);
            }

            if (!hadAny) {
                addMissing(rule, rule.path.join(", "));
                return;
            }

            evalValuesAgainstRule(rule, flat, rule.path.join(", "));
            return;
        }

        var isArrayRule = rule.type === "array";
        var pathResult;
        try {
            pathResult = resolvePath(userDTO, rule.path, { strictPath: strict, arrayRule: isArrayRule });
        } catch (eSingle) {
            addRuleError(rule, eSingle.message, {
                error: eSingle,
                path: rule.path,
                code: "path.resolve",
                reason: "pathResolveException"
            });
            return;
        }

        if (isArrayRule) {
            evalArrayAgainstRule(rule, pathResult);
        } else {
            evalValuesAgainstRule(rule, pathResult, String(rule.path));
        }
    }

    for (var r = 0; r < rules.length; r++) {
        var rule = rules[r];
        var errorsBeforeRule = errorEventCount;

        evaluateRule(rule);

        if (rule.stopOnFailure === true && errorEventCount > errorsBeforeRule) {
            break;
        }
    }

    return {
        valid: allErrors.length === 0,
        errors: allErrors,
        warnings: allWarnings
    };
}

// ============================================================================
// Single Entry Point: validate(policyArray, userDTO, backendDTO)
// ============================================================================

/**
 * Checks array-specific options before the rule is cloned for validation.
 */
function assertArrayRuleQuality(rule) {
    function hasOption(name) {
        return Object.prototype.hasOwnProperty.call(rule, name);
    }

    if (typeof rule.path !== "string" || !rule.path.trim()) {
        throw new Error("Policy rule.type:'array' requires a non-empty string path");
    }

    ["anyMatch", "noneMatch", "join"].forEach(function (name) {
        if (hasOption(name)) {
            throw new Error("Policy rule.type:'array' does not support " + name);
        }
    });

    function assertPrimitiveArray(name, value) {
        var failure = getPrimitiveArrayError(value);
        if (failure) throw new Error("Policy rule." + name + " must be a primitive array. " + failure.error);
    }

    ["eq", "neq", "contains", "notContains"].forEach(function (name) {
        if (hasOption(name)) assertPrimitiveArray(name, rule[name]);
    });
    ["allowedValues", "notAllowedValues"].forEach(function (name) {
        if (hasOption(name) && typeof rule[name] !== "function") assertPrimitiveArray(name, rule[name]);
    });

    if (hasOption("anyOf")) {
        var alternatives = rule.anyOf;
        if (!Array.isArray(alternatives) || alternatives.length === 0) {
            throw new Error("Policy rule.anyOf must be a non-empty array of primitive arrays");
        }
        for (var i = 0; i < alternatives.length; i++) {
            if (!Object.prototype.hasOwnProperty.call(alternatives, i)) {
                throw new Error("Policy rule.anyOf must not be sparse (index " + i + ")");
            }
            assertPrimitiveArray("anyOf[" + i + "]", alternatives[i]);
        }
    }

    ["length", "minLength", "maxLength"].forEach(function (name) {
        if (hasOption(name) && (!isIntegerLikeNumber(rule[name]) || rule[name] < 0)) {
            throw new Error("Policy rule." + name + " must be a non-negative integer");
        }
    });
    if (rule.minLength > rule.maxLength) {
        throw new Error("Policy rule.minLength cannot exceed maxLength");
    }
    if (rule.length < rule.minLength || rule.length > rule.maxLength) {
        throw new Error("Policy rule.length must be within minLength and maxLength");
    }

    ["unique", "ignoreOrder", "strictPath"].forEach(function (name) {
        if (hasOption(name) && typeof rule[name] !== "boolean") {
            throw new Error("Policy rule." + name + " must be a boolean");
        }
    });
    if (hasOption("onMissing") && ["pass", "warn", "fail"].indexOf(rule.onMissing) === -1) {
        throw new Error("Policy rule.onMissing must be 'pass', 'warn', or 'fail'");
    }
}

/**
 * Validates the quality of a policy rule.
 *
 * errorMessage and missingMessage may be strings or functions(ctx).
 *
 * @param {Object} rule
 * @throws {Error}
 */
function assertRuleQuality(rule) {
    if (!rule) throw new Error("Policy rule is null/undefined");

    if (rule.errorMessage !== undefined &&
        typeof rule.errorMessage !== "string" &&
        typeof rule.errorMessage !== "function") {
        throw new Error("Policy rule.errorMessage must be a string or a function");
    }

    if (rule.missingMessage !== undefined &&
        typeof rule.missingMessage !== "string" &&
        typeof rule.missingMessage !== "function") {
        throw new Error("Policy rule.missingMessage must be a string or a function");
    }

    if (rule.warningMessage !== undefined &&
        typeof rule.warningMessage !== "string" &&
        typeof rule.warningMessage !== "function") {
        throw new Error("Policy rule.warningMessage must be a string or a function");
    }

    if (rule.stopOnFailure !== undefined && typeof rule.stopOnFailure !== "boolean") {
        throw new Error("Policy rule.stopOnFailure must be a boolean");
    }

    if (rule.type === "object") {
        var lpOk = (typeof rule.leftPath === "string") || Array.isArray(rule.leftPath);
        var rpOk = (typeof rule.rightPath === "string") || Array.isArray(rule.rightPath);

        if (!lpOk || !rpOk) {
            throw new Error("Policy rule.type:'object' requires leftPath and rightPath (string or array of strings)");
        }

        if (Array.isArray(rule.leftPath) !== Array.isArray(rule.rightPath)) {
            throw new Error("Policy rule.type:'object': leftPath and rightPath must both be arrays or both be strings");
        }

        if (Array.isArray(rule.leftPath) && rule.leftPath.length !== rule.rightPath.length) {
            throw new Error("Policy rule.type:'object': leftPath and rightPath arrays must have equal length");
        }

        if (rule.anyMatch === true && rule.noneMatch === true) {
            throw new Error("Policy rule.anyMatch and rule.noneMatch cannot both be true");
        }

        if (rule.join) {
            throw new Error("Policy rule.type:'object' does not support join");
        }

        return;
    }

    if (rule.type === "array") {
        assertArrayRuleQuality(rule);
        return;
    }

    var isArrayPath = Array.isArray(rule.path);
    var isStringPath = (typeof rule.path === "string");

    if (!isArrayPath && !isStringPath) {
        throw new Error("Policy rule.path must be a string or an array of strings");
    }

    if (rule.join && !isArrayPath) {
        throw new Error("Policy rule.join is only allowed when rule.path is an array");
    }

    if (rule.anyMatch === true && rule.noneMatch === true) {
        throw new Error("Policy rule.anyMatch and rule.noneMatch cannot both be true");
    }
}

/**
 * Validates a userDTO against a policy, and optionally validates selected parts
 * against backendDTO using object-compare rules (type:"object").
 *
 * Policy messages:
 * - errorMessage may be a string or a function(ctx)
 * - missingMessage may be a string or a function(ctx)
 *
 * @param {Array<Object>} policy
 * @param {Object} userDTO
 * @param {Object} backendDTO
 * @returns {{valid:boolean, errors:Array<string>, warnings:Array<string>}}
 * @throws {Error}
 */
function validate(policy, userDTO, backendDTO) {
    if (!Array.isArray(policy)) {
        throw new Error("Policy must be an array of rules");
    }

    var internalPolicy = [];
    for (var i = 0; i < policy.length; i++) {
        assertRuleQuality(policy[i]);
        internalPolicy.push(cloneRuleValue(policy[i]));
    }

    return validateDtoMulti(userDTO, backendDTO, internalPolicy);
}
