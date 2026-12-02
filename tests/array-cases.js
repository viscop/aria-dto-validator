var assert = require("assert");

module.exports = function runArrayCases(action, systemShim) {
    var outcomes = [];

    function check(name, test) {
        var failures = [];
        try {
            test();
        } catch (e) {
            failures.push(e && e.stack ? e.stack : String(e));
        }
        outcomes.push({ name: name, fileName: "inline-array", failures: failures });
    }

    function run(rule, dto) {
        return action([rule], dto, undefined, systemShim);
    }

    check("missing paths and incomplete projections follow onMissing", function () {
        var dto = { groups: [{ Id: "a" }, {}] };
        var missingPaths = ["ids", "request.ids", "groups[2].ids", "groups[*].Id"];
        var modes = [undefined, "pass", "warn", "fail"];

        missingPaths.forEach(function (path) {
            modes.forEach(function (mode) {
                // Equality would also pass if the incomplete projection were silently truncated.
                var rule = { type: "array", path: path, eq: ["a"] };
                if (mode !== undefined) rule.onMissing = mode;
                rule.missingMessage = function (ctx) { return ctx.reason + " at " + ctx.path; };
                rule.warningMessage = "Incomplete projection or missing path";

                assert.deepStrictEqual(run(rule, dto), {
                    valid: mode !== "fail",
                    errors: mode === "fail" ? ["missing at " + path] : [],
                    warnings: mode === "warn" ? [rule.warningMessage] : []
                }, path + " with onMissing=" + mode);
            });
        });

        assert.deepStrictEqual(run({
            type: "array", path: "groups[*].Id", eq: ["different"],
            onMissing: "warn", missingMessage: "Fallback warning"
        }, dto), { valid: true, errors: [], warnings: ["Fallback warning"] });
    });

    check("unsupported array elements fail for direct and wildcard paths", function () {
        var invalidArrays = [[{}], [[1]], [null], [undefined], [NaN], [Infinity], [-Infinity], new Array(1)];
        invalidArrays.forEach(function (ids) {
            ["ids", "ids[*]"].forEach(function (path) {
                assert.deepStrictEqual(run({
                    type: "array", path: path, onMissing: "warn", errorMessage: "Invalid element"
                }, { ids: ids }), { valid: false, errors: ["Invalid element"], warnings: [] });
            });
        });

        ["ids", "ids[*]"].forEach(function (path) {
            assert.deepStrictEqual(run({
                type: "array", path: path, onMissing: "warn", errorMessage: "Existing undefined value"
            }, { ids: undefined }), { valid: false, errors: ["Existing undefined value"], warnings: [] });
        });
        assert.deepStrictEqual(run({
            type: "array", path: "items[*].id", onMissing: "warn", errorMessage: "Existing undefined element"
        }, { items: [{ id: undefined }] }), { valid: false, errors: ["Existing undefined element"], warnings: [] });
    });

    check("invalid array policies are rejected before validation", function () {
        function rejects(option, value, message) {
            var rule = { type: "array", path: "ids" };
            rule[option] = value;
            assert.throws(function () { run(rule, {}); }, message, "Invalid " + option);
        }

        [["ids"], undefined, 1, "", "  "].forEach(function (path) { rejects("path", path, /string path/); });
        rejects("join", "", /does not support join/);
        rejects("anyMatch", true, /does not support anyMatch/);
        rejects("noneMatch", false, /does not support noneMatch/);

        ["eq", "neq", "contains", "notContains", "allowedValues", "notAllowedValues"].forEach(function (option) {
            [1, null, undefined, [{}], [[1]], [null], [undefined], [NaN], [Infinity], new Array(1)].forEach(function (value) {
                rejects(option, value, /must be a primitive array/);
            });
        });

        [undefined, [], {}, [1], [new Array(1)], new Array(1)].forEach(function (value) {
            rejects("anyOf", value, /Policy rule\.anyOf/);
        });
        ["length", "minLength", "maxLength"].forEach(function (option) {
            [-1, 1.5, "1", Infinity, NaN, null].forEach(function (value) {
                rejects(option, value, /non-negative integer/);
            });
        });
        ["unique", "ignoreOrder", "strictPath"].forEach(function (option) {
            rejects(option, "true", /must be a boolean/);
        });
        rejects("onMissing", "skip", /Policy rule\.onMissing/);

        assert.throws(function () {
            run({ type: "array", path: "ids", minLength: 2, maxLength: 1 }, {});
        }, /minLength cannot exceed maxLength/);
        assert.throws(function () {
            run({ type: "array", path: "ids", length: 1, minLength: 2 }, {});
        }, /length must be within minLength and maxLength/);
    });

    check("array rules reuse frozen inputs and provide custom message context", function () {
        var ids = Object.freeze(["b", "a"]);
        var dto = Object.freeze({ ids: ids });
        var expected = Object.freeze(["a", "b"]);
        var alternatives = Object.freeze([Object.freeze(["a"]), expected]);
        var message = function (ctx) {
            return ctx.path + "=" + ctx.value.join(",") + " (" + ctx.reason + ")";
        };
        var rule = Object.freeze({
            type: "array", path: "ids", eq: expected, anyOf: alternatives, ignoreOrder: true, errorMessage: message
        });
        var policy = Object.freeze([rule]);

        assert.strictEqual(action(policy, dto, undefined, systemShim).valid, true);
        assert.deepStrictEqual(action(policy, { ids: ["a"] }, null, systemShim), {
            valid: false, errors: ["ids=a (Array does not equal expected array (eq))"], warnings: []
        });
        assert.strictEqual(action(policy, dto, undefined, systemShim).valid, true);
        assert.deepStrictEqual(ids, ["b", "a"]);
        assert.deepStrictEqual(expected, ["a", "b"]);
        assert.deepStrictEqual(alternatives, [["a"], ["a", "b"]]);
        assert.strictEqual(rule.errorMessage, message);
    });

    check("array failures expose structured codes and existing callback context", function () {
        var backend = { requestId: "request-1" };
        var cases = [
            { value: 1, code: "array.type" },
            { value: {}, path: "ids[*]", code: "array.type" },
            { value: [null], code: "array.element" },
            { value: [null], path: "ids[*]", code: "array.element" },
            { value: new Array(1), code: "array.sparse" },
            { value: new Array(1), path: "ids[*]", code: "array.sparse" },
            { length: 2, code: "array.length" },
            { minLength: 2, code: "array.minLength" },
            { maxLength: 0, code: "array.maxLength" },
            { unique: true, value: [1, 1], code: "array.unique" },
            { eq: [2], path: "ids[*]", code: "array.eq" },
            { neq: [1], code: "array.neq" },
            { anyOf: [["1"]], code: "array.anyOf" },
            { contains: ["1"], code: "array.contains" },
            { notContains: [1], code: "array.notContains" },
            { allowedValues: ["1"], code: "array.allowedValues" },
            { notAllowedValues: [1], code: "array.notAllowedValues" },
            { path: "ids[", code: "path.resolve" },
            { path: "ids.Id", strictPath: true, code: "path.resolve" }
        ];

        cases.forEach(function (test) {
            var dto = { ids: Object.prototype.hasOwnProperty.call(test, "value") ? test.value : [1] };
            var received = [];
            var rule = {
                type: "array",
                path: test.path || "ids",
                errorMessage: function (ctx) { received.push(ctx); return ctx.code; }
            };
            Object.keys(test).forEach(function (name) {
                if (name !== "value" && name !== "code" && name !== "path") rule[name] = test[name];
            });

            assert.deepStrictEqual(action([rule], dto, backend, systemShim), {
                valid: false, errors: [test.code], warnings: []
            }, JSON.stringify(test));
            assert.strictEqual(received.length, 1);
            var ctx = received[0];
            assert.strictEqual(ctx.rule, ctx.schema);
            assert.notStrictEqual(ctx.rule, rule);
            assert.strictEqual(ctx.userDTO, dto);
            assert.strictEqual(ctx.backendDTO, backend);
            assert.strictEqual(ctx.path, rule.path);
            assert.strictEqual(typeof ctx.reason, "string");
            if (test.code === "array.eq") {
                assert.strictEqual(ctx.paths, "ids[*]");
                assert.deepStrictEqual(ctx.value, [1]);
            }
            if (test.code === "path.resolve") assert.ok(ctx.error instanceof Error);
        });
    });

    check("a failing array gate skips later providers even when its message is a duplicate", function () {
        var providerCalls = 0;
        var dto = { id: "blocked", ids: [1] };
        var policy = [
            { type: "string", path: "id", eq: "approved", errorMessage: "Gate failed" },
            {
                type: "array", path: "ids", eq: [2], stopOnFailure: true,
                errorMessage: function (ctx) { return ctx.code === "array.eq" ? "Gate failed" : ctx.code; }
            },
            {
                type: "number", path: "ids[*]",
                allowedValues: function () { providerCalls++; return [1]; }
            }
        ];

        assert.deepStrictEqual(action(policy, dto, undefined, systemShim), {
            valid: false, errors: ["Gate failed"], warnings: []
        });
        assert.strictEqual(providerCalls, 0);

        policy[1].stopOnFailure = false;
        assert.strictEqual(action(policy, dto, undefined, systemShim).valid, false);
        assert.strictEqual(providerCalls, 1);

        policy[1].stopOnFailure = true;
        policy[1].eq = [1];
        assert.strictEqual(action(policy, dto, undefined, systemShim).valid, false);
        assert.strictEqual(providerCalls, 2);
    });

    check("array path errors and missing-value modes participate in fail-fast", function () {
        var dto = { groups: [{ Id: "a" }, {}], port: 443 };
        var providerCalls = 0;
        function message(ctx) { return ctx.code; }
        var rule = {
            type: "array", path: "groups[*].Id", eq: ["a"], stopOnFailure: true, onMissing: "fail",
            missingMessage: message, warningMessage: message, errorMessage: message
        };
        var policy = [rule, {
            type: "number", path: "port",
            notAllowedValues: function () { providerCalls++; return [80]; }
        }];

        assert.deepStrictEqual(action(policy, dto, undefined, systemShim), {
            valid: false, errors: ["path.missing"], warnings: []
        });
        assert.strictEqual(providerCalls, 0);

        rule.onMissing = "warn";
        assert.deepStrictEqual(action(policy, dto, undefined, systemShim), {
            valid: true, errors: [], warnings: ["path.missing"]
        });
        assert.strictEqual(providerCalls, 1);

        rule.path = "groups[";
        assert.deepStrictEqual(action(policy, dto, undefined, systemShim), {
            valid: false, errors: ["path.resolve"], warnings: []
        });
        assert.strictEqual(providerCalls, 1);
    });

    check("lazy array providers receive the complete collection and run after earlier constraints", function () {
        var dto = { groups: [{ Id: "1" }, { Id: 1 }] };
        var backend = { allowed: Object.freeze([1, "1"]) };
        var calls = [];
        var rule = {
            type: "array", path: "groups[*].Id", length: 2,
            allowedValues: function (ctx) { calls.push(ctx); return ctx.backendDTO.allowed; },
            notAllowedValues: function (ctx) { calls.push(ctx); return [2, false]; },
            errorMessage: function (ctx) { return ctx.code; }
        };

        assert.strictEqual(action([rule], dto, backend, systemShim).valid, true);
        assert.deepStrictEqual(calls.map(function (ctx) { return ctx.option; }), ["allowedValues", "notAllowedValues"]);
        calls.forEach(function (ctx) {
            assert.deepStrictEqual(ctx.value, ["1", 1]);
            assert.strictEqual(ctx.path, rule.path);
            assert.strictEqual(ctx.paths, rule.path);
            assert.strictEqual(ctx.userDTO, dto);
            assert.strictEqual(ctx.backendDTO, backend);
            assert.strictEqual(ctx.rule, ctx.schema);
            assert.notStrictEqual(ctx.rule, rule);
        });

        calls.length = 0;
        assert.deepStrictEqual(action([rule], { groups: [] }, backend, systemShim).errors, ["array.length"]);
        assert.strictEqual(calls.length, 0);

        assert.deepStrictEqual(action([rule], { groups: [{ Id: "1" }, { Id: 2 }] }, backend, systemShim).errors,
            ["array.allowedValues"]);
        assert.deepStrictEqual(calls.map(function (ctx) { return ctx.option; }), ["allowedValues"]);

        rule.allowedValues = function () { return null; };
        rule.notAllowedValues = function () { return [1]; };
        assert.deepStrictEqual(action([rule], dto, backend, systemShim).errors, ["array.notAllowedValues"]);
        rule.notAllowedValues = function () { return undefined; };
        assert.strictEqual(action([rule], dto, backend, systemShim).valid, true);
    });

    check("array providers use shared codes for exceptions and invalid lists", function () {
        ["allowedValues", "notAllowedValues"].forEach(function (option) {
            var exception = new Error("backend lookup failed");
            var received;
            var rule = {
                type: "array", path: "ids",
                errorMessage: function (ctx) { received = ctx; return ctx.code; }
            };

            rule[option] = function () { throw exception; };
            assert.deepStrictEqual(run(rule, { ids: [1] }).errors, ["rule." + option + ".providerException"]);
            assert.strictEqual(received.option, option);
            assert.strictEqual(received.error, exception);

            ["1", [undefined], new Array(1)].forEach(function (list) {
                rule[option] = function () { return list; };
                assert.deepStrictEqual(run(rule, { ids: [1] }).errors, ["rule." + option + ".invalid"]);
                assert.strictEqual(received.option, option);
                assert.deepStrictEqual(received.value, [1]);
            });
        });
    });

    return outcomes;
};
