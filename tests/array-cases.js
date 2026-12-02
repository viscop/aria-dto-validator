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

    return outcomes;
};
