# Aria DTO Validator

A JavaScript validator for VMware Aria Automation / Aria Orchestrator that validates DTOs against business policies.

The DTO Validator is designed to simplify input validation for Aria Automation forms, form actions, and Aria Orchestrator workflows. It lets validation rules be expressed as declarative policies and reused wherever the same request data must be checked.

When an Aria Automation catalog item, Day 2 action, or resource action is submitted through the regular request process, the configured validation action is executed as part of the form behavior. When the same workflow is invoked through the REST API, that form-level validation path is not involved. In that case, validation must be implemented inside the workflow before the data is trusted or processed.

The DTO Validator supports both use cases with the same policy format: use it in form actions for immediate feedback during catalog use, and reuse the same policy in workflows that can also be started through API automation.

The validator also performs explicit type handling based on the policy. For example, values supplied as strings by form inputs can be validated as `number` or integer-like values in the policy, which reduces boilerplate conversion logic in form actions and workflows.

## Related article

I wrote a introduction to the idea behind this project here:

[Policy-Based Input Validation in VMware Aria Orchestrator](https://www.visualdomain.ch/?p=112)

The article explains the motivation behind the validator, shows why UI validation alone is not enough, and includes practical examples for integrating the framework into VMware Aria Automation custom form actions and Aria Orchestrator workflows.

## Table of Contents

- [Usage in Aria Automation](#usage-in-aria-automation)
- [Policy Format](#policy-format)
- [Quick Start](#quick-start)
- [Path Syntax](#path-syntax)
- [Rule Structure](#rule-structure)
- [Fail-Fast Validation](#fail-fast-validation)
- [Lazy Allowed-Value Providers](#lazy-allowed-value-providers)
- [String Rules](#string-rules)
- [Number Rules](#number-rules)
- [Boolean Rules](#boolean-rules)
- [Date Rules](#date-rules)
- [Array Rules](#array-rules)
- [Object Comparison with backendDTO](#object-comparison-with-backenddto)
- [Missing Values](#missing-values)
- [Custom Messages](#custom-messages)
- [Context Codes](#context-codes)
- [Reusable Policy Building Blocks](#reusable-policy-building-blocks)
- [Complete Workflow Example](#complete-workflow-example)
- [Developer Notes](#developer-notes)
- [Design Choice: Single Action](#design-choice-single-action)
- [Testing](#testing)
- [AI Disclosure](#ai-disclosure)
- [License](#license)

## Usage in Aria Automation

The `validateDto` script can be used as an Aria/vRO Action. It expects these variables:

| Name         | Type   | Description                                                                                                         |
| ------------ | ------ | ------------------------------------------------------------------------------------------------------------------- |
| `policy`     | Array  | List of validation rules.                                                                                           |
| `userDTO`    | Object | The input/request data to validate. Despite the name, this does not have to be a user object.                       |
| `backendDTO` | Object | Optional reference data, such as catalog, API, or backend lookup results. Required only for `type: "object"` rules. |

Return value:

```javascript
{
  valid: true,
  errors: [],
  warnings: []
}
```

If validation fails, `valid` is set to `false` and `errors` contains unique error messages.

`backendDTO` can be omitted, `null`, or `{}` for `string`, `number`, `boolean`, `date`, and `array` rules. `type: "object"` requires reference values from `backendDTO`.

## Policy Format

The validator accepts the policy as a JavaScript array of rule objects. JSON-compatible policies are supported as long as they are passed to `validate(...)` as an already parsed array.

```javascript
var userDTO = {
  environment: actionInput, // value of actionInput e.x = test
};

backendDTO = null; // No validation against the backend

var policyJson =
  '[{"path":"environment","type":"string","allowedValues":["dev","test","prod"]}]';
var policy = JSON.parse(policyJson);

var result = System.getModule("ch.org.security.validation").validateDto(
  policy,
  userDTO,
  backendDTO,
);
```

A raw JSON string is not parsed automatically by the validator. Passing the string directly would fail because `validate(...)` expects an array:

```javascript
// This is not supported directly:
var result = System.getModule("ch.org.security.validation").validateDto(
  policyJson,
  userDTO,
  backendDTO,
);
```

Pure JSON policies are useful when rules should be stored in configuration, read from external sources, or shared between form actions and workflows. Keep in mind that JSON cannot contain JavaScript functions, so dynamic message callbacks and lazy `allowedValues` or `notAllowedValues` providers are available only when the policy is built as JavaScript.

The same applies to regular expressions. JSON has no native regular expression type, so JSON-based policies must store regex patterns as strings:

```json
{
  "path": "hostname",
  "type": "string",
  "regex": "^[a-z0-9-]+$"
}
```

When policies are defined as native JavaScript objects, for example in a vRO Action that returns a policy array, regular expression literals can be used directly:

```javascript
var policy = [
  {
    path: "hostname",
    type: "string",
    regex: /^[a-z0-9-]+$/,
  },
];
```

Even when the base policy is stored as static JSON, it can still be adjusted after parsing. This is useful when most rules should come from an Aria Configuration Element, but selected values depend on runtime context such as environment, tenant, project, or catalog item.

```javascript
var policyJson = configurationElement.getAttributeWithKey(
  "dtoValidationPolicy",
).value;
var policy = JSON.parse(policyJson);

var environment = userDTO.request.environment;

for (var i = 0; i < policy.length; i++) {
  if (policy[i].path === "request.size.memoryGb") {
    policy[i].allowedValues =
      environment === "prod" ? [8, 16, 32, 64] : [2, 4, 8, 16];
  }
}

var result = System.getModule("ch.org.security.validation").validateDto(
  policy,
  userDTO,
  backendDTO,
);
```

This pattern keeps the policy centrally configurable while still allowing the workflow or action to apply context-specific validation rules before execution.

## Quick Start

Before using the validator, create an Aria Orchestrator Action named `validateDto`
in the module where you want to publish the framework, for example
`ch.org.security.validation`. Paste the full contents of `validateDto.js` into
that Action and configure the Action inputs as `policy`, `userDTO`, and
`backendDTO`.

```javascript
var userDTO = {
  hostname: "app01",
  cpu: 4,
  environment: "prod",
  ports: [{ from: 443, to: 443 }],
};

var policy = [
  {
    path: "hostname",
    type: "string",
    minLength: 3,
    maxLength: 30,
    regex: "^[a-z0-9-]+$",
    errorMessage: "Hostname is invalid.",
  },
  {
    path: "cpu",
    type: "number",
    integerOnly: true,
    allowedValues: [2, 4, 8],
    errorMessage: "CPU must be 2, 4, or 8.",
  },
  {
    path: "environment",
    type: "string",
    allowedValues: ["dev", "test", "prod"],
    errorMessage: "Environment is not allowed.",
  },
];

var result = System.getModule("ch.org.security.validation").validateDto(
  policy,
  userDTO,
);

if (!result.valid) {
  throw "DTO validation failed: " + result.errors.join("; ");
}
```

The `validateDto` Action body/source file already includes the Action entry point:

```javascript
var result = validate(policy, userDTO, backendDTO);
return result;
```

## Path Syntax

Rules read values from `userDTO` through `path`.

| Syntax         | Example                    | Meaning                                              |
| -------------- | -------------------------- | ---------------------------------------------------- |
| Dot notation   | `vm.name`                  | Read an object property.                             |
| Array index    | `nics[0].network`          | Read a specific array element.                       |
| Wildcard       | `nics[*].network`          | Read all array elements.                             |
| Quoted key     | `customProperties["a.b"]`  | Read property names with special characters or dots. |
| Multiple paths | `["portStart", "portEnd"]` | Evaluate values from several paths together.         |

With `strictPath: true`, scalar rules must address array fields with `[n]` or `[*]`. An array rule can also select an array directly at the end of its path. See [Array Rules](#array-rules).

## Rule Structure

```javascript
{
  path: "vm.name",
  type: "string",
  onMissing: "fail",
  errorMessage: "VM name is invalid.",
  missingMessage: "VM name is missing."
}
```

Common options:

| Option           | Description                                                       |
| ---------------- | ----------------------------------------------------------------- |
| `path`           | A single string for `array` rules. Scalar rules accept a string or array of strings. `object` rules use `leftPath` and `rightPath`. |
| `type`           | `string`, `number`, `boolean`, `date`, `array`, or `object`.        |
| `onMissing`      | Behavior when no value is found: `pass` default, `warn`, `fail`.  |
| `anyMatch`       | For multiple resolved values, at least one valid value is enough. |
| `noneMatch`      | No resolved value may satisfy the rule.                           |
| `errorMessage`   | Custom error message as a string or function.                     |
| `missingMessage` | Custom message for missing paths as a string or function.         |
| `warningMessage` | Custom warning message for `onMissing: "warn"`.                   |
| `strictPath`     | Requires explicit array traversal. Defaults to `false`.           |
| `stopOnFailure`  | Stops policy evaluation when this rule produces an error.          |

`anyMatch` and `noneMatch` cannot be enabled at the same time. Array rules reject `anyMatch`, `noneMatch`, and `join`.

The policy array itself is evaluated as an implicit AND: all rules must pass for `result.valid` to be `true`. If multiple conditions must be satisfied for the same value, add multiple rules for the same `path`.

```javascript
var policy = [
  {
    path: "hostname",
    type: "string",
    minLength: 3,
    errorMessage: "Hostname is too short.",
  },
  {
    path: "hostname",
    type: "string",
    regex: "^[a-z0-9-]+$",
    errorMessage: "Hostname contains invalid characters.",
  },
];
```

## Fail-Fast Validation

Rules are evaluated in policy order. By default, validation continues after a failed rule so that all applicable errors can be returned together.

Set `stopOnFailure: true` on a rule when later rules must only run after that rule succeeds. This is useful for security gates, prerequisite checks, or validations whose later steps assume that the input already has a safe format.

```javascript
var policy = [
  {
    path: "commandParameter",
    type: "string",
    regex: "^(?!-)[A-Za-z0-9._-]+$",
    onMissing: "fail",
    stopOnFailure: true,
    errorMessage: "The command parameter contains unsafe characters.",
  },
  {
    path: "commandParameter",
    type: "string",
    allowedValues: ["start", "stop", "status"],
    onMissing: "fail",
    errorMessage: "The command parameter is not approved.",
  },
];
```

If the regular expression check fails, the `allowedValues` rule is not evaluated. If the first rule succeeds, validation continues with the allowlist check.

`stopOnFailure` applies only to errors produced by the current rule. Warnings do not stop evaluation. If the option is omitted or set to `false`, the existing error-collection behavior is preserved. The validator still checks the structure of the complete policy before evaluating DTO values, so malformed later rules are rejected even when an earlier validation rule would stop evaluation.

## Lazy Allowed-Value Providers

`allowedValues` and `notAllowedValues` can be configured either as arrays or as synchronous provider functions. A provider is called only when validation reaches that option. Earlier checks in the same rule must succeed first, and a provider in a later rule is not called when an earlier `stopOnFailure` rule fails.

This is useful when values require a backend lookup that should only happen after the input has passed inexpensive format and security checks.

```javascript
var policy = [
  {
    path: "newMountpoint",
    type: "string",
    nullOrEmpty: true,
    minLength: 2,
    maxLength: 50,
    regex: /^\/[a-zA-Z0-9]+(\/[a-zA-Z0-9]+)*$/,
    notAllowedValues: function (ctx) {
      if (ctx.userDTO.osFamily === "WIN") {
        return null;
      }

      return System.getModule("com.example.vm")
        .getMountPoints(ctx.userDTO.vmName)
        .map(function (item) {
          return item.mountpoint;
        });
    },
    errorMessage: function (ctx) {
      switch (ctx.code) {
        case "string.regex":
          return "The mount point contains invalid characters.";
        case "string.notAllowedValues":
          return "The mount point is already in use.";
        case "rule.notAllowedValues.providerException":
          return "Existing mount points could not be loaded.";
        default:
          return "The mount point is invalid: " + ctx.reason;
      }
    },
  },
];
```

For `null`, an empty string with `nullOrEmpty: true`, a failed length check, or a failed `regex`, the provider in this example is not called. If the provider returns `null` or `undefined`, the corresponding `allowedValues` or `notAllowedValues` constraint is disabled for that value.

Providers receive the following context:

| Field             | Content                                                        |
| ----------------- | -------------------------------------------------------------- |
| `value`           | The current value after type coercion and earlier processing.  |
| `option`          | `allowedValues` or `notAllowedValues`.                         |
| `rule` / `schema` | The current internally cloned rule.                            |
| `userDTO`         | The full user DTO.                                             |
| `backendDTO`      | The full backend DTO.                                          |
| `path` / `paths`  | The path or path list associated with the current value set.   |

Provider functions must be synchronous and must return an array, `null`, or `undefined`. Promises are not supported. Scalar rules invoke a provider once per resolved value that reaches the option. Array rules invoke it once per collection that reaches the option and pass the whole collection as `ctx.value`.

If a provider throws an exception, validation fails with `rule.allowedValues.providerException` or `rule.notAllowedValues.providerException`. A provider that returns an unsupported value or an invalid list produces `rule.allowedValues.invalid` or `rule.notAllowedValues.invalid`.

For numeric range input, `allowedValues` remains required because the requested range cannot be validated without coverage data. A lazy `allowedValues` provider returning `null` or `undefined` therefore produces `number.range.allowedValuesRequired`.

Provider functions are available only in JavaScript policies. JSON policies cannot contain functions and must continue to use static arrays.

## String Rules

```javascript
{
  path: "hostname",
  type: "string",
  trim: true,
  minLength: 3,
  maxLength: 30,
  regex: "^[a-z0-9-]+$",
  ignoreCase: true
}
```

Supported options:

| Option                             | Description                                                 |
| ---------------------------------- | ----------------------------------------------------------- |
| `nullOrEmpty`                      | Allows `null` or empty strings.                             |
| `trim`                             | Removes leading and trailing whitespace before validation.  |
| `minLength`, `maxLength`, `length` | Length checks.                                              |
| `regex`                            | RegExp or regex string.                                     |
| `ignoreCase`                       | Case-insensitive comparisons.                               |
| `eq`, `neq`                        | Exact allowed or forbidden value.                           |
| `startsWith`, `endsWith`           | Prefix or suffix checks.                                    |
| `contains`, `notContains`          | Required or forbidden substring.                            |
| `anyOf`                            | List of alternative conditions, such as `const` or `regex`. |
| `allowedValues`                    | Allowed strings as an array or synchronous provider function. |
| `notAllowedValues`                 | Forbidden strings as an array or synchronous provider function. |

`allowedValues` and `notAllowedValues` must contain only strings. Both comparisons are case-sensitive by default and respect `ignoreCase: true`.

For example, this rule rejects reserved user names regardless of capitalization:

```javascript
{
  path: "request.userName",
  type: "string",
  notAllowedValues: ["admin", "root", "system"],
  ignoreCase: true,
  errorMessage: "This user name is reserved."
}
```

Example:

```javascript
{
  path: "request.ownerEmail",
  type: "string",
  regex: "^[^@]+@example\\.com$",
  ignoreCase: true,
  onMissing: "fail",
  errorMessage: "Owner email must be an example.com address."
}
```

## Number Rules

```javascript
{
  path: "cpu",
  type: "number",
  integerOnly: true,
  min: 2,
  max: 16
}
```

Supported options:

| Option                   | Description                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------- |
| `nullOrEmpty`            | Allows `null` or empty values.                                                        |
| `integerOnly`            | Allows integers only.                                                                 |
| `min`, `max`             | Inclusive numeric range.                                                              |
| `between`                | Shortcut for `[min, max]`.                                                            |
| `gt`, `gte`, `lt`, `lte` | Comparison operators.                                                                 |
| `eq`, `neq`              | Must equal or must not equal.                                                         |
| `multipleOf`             | Must be a multiple of the configured value.                                           |
| `allowedValues`          | Allowed numbers/ranges as an array or synchronous provider function.                  |
| `notAllowedValues`       | Forbidden numbers/ranges as an array or synchronous provider function.                |
| `allowRangeInput`        | Allows inputs such as `"4609-4615"` if the range is fully covered by `allowedValues`. |

`notAllowedValues` supports the same number and range notation as `allowedValues`. This is useful for reserved ports or blocked numeric ranges:

```javascript
{
  path: "port",
  type: "number",
  integerOnly: true,
  notAllowedValues: ["20-30", 3389],
  errorMessage: "Port is reserved."
}
```

Port example:

```javascript
{
  path: "firewallRules[*].port",
  type: "number",
  integerOnly: true,
  allowedValues: [22, 80, 443, "8000-8100"],
  errorMessage: "Port is not approved."
}
```

Range inputs can be composed from two fields:

```javascript
{
  path: ["portStart", "portEnd"],
  join: "-",
  type: "number",
  integerOnly: true,
  allowedValues: ["4609-4615", 443],
  errorMessage: "Port range is not allowed."
}
```

Range input is detected automatically when a rule uses `join` and the joined value looks like a numeric range, for example `"4609-4615"`. In that case, `allowRangeInput` is not required.

For a single field that already contains a range string, set `allowRangeInput: true` explicitly. This keeps normal `number` fields strict and avoids accepting accidental range-like input.

`allowRangeInput` changes how number values are interpreted when the resolved value is a range string such as `"4609-4615"`. Instead of validating only a single numeric value, the validator checks whether the full requested range is covered by `allowedValues`.

This is useful for Aria forms where users enter a start and end value, for example firewall port ranges. With `join: "-"`, two fields can be combined into one range string before validation.

Example:

```javascript
var userDTO = {
  portStart: "4609",
  portEnd: "4615",
};

var policy = [
  {
    path: ["portStart", "portEnd"],
    join: "-",
    type: "number",
    integerOnly: true,
    allowedValues: ["4600-4620", 443],
    errorMessage: "Port range is not allowed.",
  },
];
```

In this example, the input becomes `"4609-4615"` and is valid because the entire range is covered by `"4600-4620"`. If the user submits `"4590-4615"`, validation fails because the requested range starts outside the allowed range.

When `allowRangeInput` is used, `allowedValues` is required. Range input cannot be combined with numeric comparison options such as `min`, `max`, `gt`, `lt`, `eq`, `neq`, or `multipleOf`.

Single-field range example:

```javascript
{
  path: "portRange",
  type: "number",
  allowRangeInput: true,
  integerOnly: true,
  allowedValues: ["4600-4620", 443],
  errorMessage: "Port range is not allowed."
}
```

## Boolean Rules

Boolean values can be supplied as `true`/`false`, `"true"`/`"false"`, `"1"`/`"0"`, or `1`/`0`.

```javascript
{
  path: "backup.enabled",
  type: "boolean",
  eq: true,
  errorMessage: "Backup must be enabled."
}
```

Supported options are `eq` and `neq`.

## Date Rules

Date rules accept JavaScript `Date` values or parseable date strings.

```javascript
{
  path: "expiresAt",
  type: "date",
  gte: true,
  referenceDate: "2026-01-01T00:00:00Z",
  errorMessage: "Expiration date must be after the reference date."
}
```

Supported options:

| Option                   | Description                                          |
| ------------------------ | ---------------------------------------------------- |
| `nullOrEmpty`            | Allows `null` or empty values.                       |
| `referenceDate`          | Comparison date. If omitted, `new Date()` is used.   |
| `offset`                 | Expected offset from the reference date in seconds.  |
| `offsetTolerance`        | Tolerance for `offset` in milliseconds.              |
| `eq`, `min`, `max`       | Exact date or boundaries.                            |
| `gt`, `gte`, `lt`, `lte` | Compare against `referenceDate` or the current time. |

Note: `min` and `max` use `System.getDateFromFormat(...)` in the script and are therefore intended for the Aria/vRO runtime.

## Array Rules

`type: "array"` validates the collection selected by one string `path`. Use it for dense arrays of strings, finite numbers, and booleans. Arrays may mix these types. Scalars, objects, nested arrays, `null`, `undefined`, `NaN`, `Infinity`, and sparse arrays fail validation. Comparisons use strict equality, so `"1"`, `1`, and `true` are distinct values.

Array rules take their comparison values from the policy and can run without `backendDTO`. Use `type: "object"` to compare complex structures, including arrays of objects or nested arrays, with backend data. See [Object Comparison with backendDTO](#object-comparison-with-backenddto).

| Option | Description | Default |
| ------ | ----------- | ------- |
| `eq` | The collection must equal this primitive array. | Unset |
| `neq` | The collection must differ from this primitive array. | Unset |
| `anyOf` | The collection must equal at least one alternative. Provide a non-empty list of primitive arrays. | Unset |
| `contains` | Every value in this primitive array must occur in the collection. | Unset |
| `notContains` | No value in this primitive array may occur in the collection. | Unset |
| `allowedValues` | Every collection element must occur in the primitive array supplied directly or by a synchronous provider. | Unset |
| `notAllowedValues` | No collection element may occur in the primitive array supplied directly or by a synchronous provider. | Unset |
| `length` | Requires an exact element count. | Unset |
| `minLength` | Requires at least this many elements. | Unset |
| `maxLength` | Allows at most this many elements. | Unset |
| `unique` | Set to `true` to reject duplicate elements. | `false` |
| `ignoreOrder` | Set to `true` to ignore order for `eq`, `neq`, and `anyOf`. | `false` |

All configured constraints must pass. Length constraints take non-negative integers and must be consistent with each other. Equality always compares the full array and counts duplicates. For example, `[1, 1, 2]` equals `[2, 1, 1]` with `ignoreOrder: true` and differs from `[1, 2, 2]`. Membership checks do not count occurrences, so `[1]` satisfies `contains: [1, 1]`.

Array rules check collection shape, length, uniqueness, equality, and containment before resolving `allowedValues` and `notAllowedValues` in that order.

Given `ids: ["a", "b"]` and `FwRules: [{ Id: "a" }, { Id: "b" }]` in `userDTO`, `ids`, `ids[*]`, and `FwRules[*].Id` all select the collection `["a", "b"]`. A direct path selects the array itself. A wildcard path collects the selected values in path order. Nested arrays require explicit indexing or expansion in the path. For example, `groups[*].ids[*]` selects elements of the inner arrays, while `groups[*].ids` selects the inner arrays as elements and fails primitive array validation. With `strictPath: true`, `ids` is valid when it selects the final array and `FwRules.Id` requires an explicit index or wildcard.

An existing empty array is evaluated against the rule, including when an empty wildcard expansion yields `[]`. An absent property, missing intermediate property, out-of-range index, or incomplete wildcard projection uses `onMissing` (`pass` by default, `warn`, or `fail`). For example, `FwRules[*].Id` uses `onMissing` when an item lacks `Id`, even if the IDs found so far match `eq`. Incompatible values fail validation, including when another branch of the same projection is missing. Use `errorMessage`, `missingMessage`, and `warningMessage` to customize the corresponding messages.

Set `stopOnFailure: true` on an array rule to stop after an array failure, a path error, or a missing-value error. Missing-value warnings allow later rules to run. Array constraints use `array.*` codes in `errorMessage` callbacks. Missing-value callbacks receive `path.missing`, path syntax and `strictPath` errors use `path.resolve`, and provider failures use the shared `rule.*` codes. See [Context Codes](#context-codes).

```javascript
var policy = [
  {
    path: "FwRules[*].Id",
    type: "array",
    eq: ["fw-001", "fw-002"],
    ignoreOrder: true,
    unique: true,
    onMissing: "fail",
    stopOnFailure: true,
    errorMessage: function (ctx) {
      if (ctx.code === "array.eq") return "The selected firewall rules do not match the approved rules.";
      return ctx.reason;
    }
  },
  {
    path: "ports",
    type: "array",
    anyOf: [[443], [443, 8443]]
  },
  {
    path: "environments",
    type: "array",
    allowedValues: ["dev", "test", "prod"],
    minLength: 1,
    maxLength: 3
  }
];
```

## Object Comparison with backendDTO

With `type: "object"`, selected parts of `userDTO` are compared against `backendDTO`. This is useful when users may only select values that came from a backend query.

The object comparison is a semantic value comparison, similar in intent to an `equals` implementation in Java. It does not check whether two objects are the same JavaScript instance. Instead, it checks whether the selected DTO structures are equal from a business perspective: the expected keys and values from the user input must be present in the backend data, recursively including nested objects and arrays.

```javascript
var userDTO = {
  networks: [{ name: "prod-net", zone: "eu" }],
};

var backendDTO = {
  allowedNetworks: [
    { name: "prod-net", zone: "eu", id: "net-123" },
    { name: "test-net", zone: "eu", id: "net-456" },
  ],
};

var policy = [
  {
    type: "object",
    leftPath: "networks",
    rightPath: "allowedNetworks",
    objectMode: "subset",
    arrayDefault: {
      quantifier: "all",
      distinct: true,
    },
    errorMessage: "At least one selected network is not allowed.",
  },
];
```

`objectMode`:

| Value       | Behavior                                                                                 |
| ----------- | ---------------------------------------------------------------------------------------- |
| `deepEqual` | Default. Both objects must contain the same keys and values.                             |
| `subset`    | All keys from `userDTO` must exist in the backend value. Extra backend keys are allowed. |

Array options:

| Option               | Description                                                            |
| -------------------- | ---------------------------------------------------------------------- |
| `quantifier: "all"`  | All left-side array elements must be found on the right side. Default. |
| `quantifier: "any"`  | At least one left-side array element must be found on the right side.  |
| `quantifier: "none"` | No left-side array element may be found on the right side.             |
| `distinct: true`     | Deduplicate left-side array elements before comparison.                |

Special rules for nested arrays:

```javascript
{
  type: "object",
  leftPath: "rules",
  rightPath: "allowedRules",
  objectMode: "subset",
  arrayDefault: { quantifier: "all", distinct: true },
  arrayRules: [
    {
      path: "rules[*].ports",
      quantifier: "any",
      distinct: true
    }
  ]
}
```

## Missing Values

By default, a path that does not resolve to any value is not treated as an error. The behavior is controlled with `onMissing`.

```javascript
{
  path: "costCenter",
  type: "string",
  onMissing: "fail",
  missingMessage: "Cost center is missing."
}
```

Possible values:

| Value  | Result                            |
| ------ | --------------------------------- |
| `pass` | No error and no warning. Default. |
| `warn` | Message is added to `warnings`.   |
| `fail` | Message is added to `errors`.     |

## Custom Messages

`errorMessage`, `missingMessage`, and `warningMessage` can be strings or functions.

```javascript
{
  path: "commandParameter",
  type: "string",
  regex: "^(?!-)[A-Za-z0-9._-]+$",
  allowedValues: ["start", "stop", "status"],
  errorMessage: function (ctx) {
    if (ctx.code === "string.regex") {
      return "The command parameter contains unsafe characters.";
    }

    if (ctx.code === "string.allowedValues") {
      return "The command parameter is not approved.";
    }

    return "The command parameter is invalid: " + ctx.reason;
  }
}
```

Depending on the situation, the context contains:

| Field             | Content                                    |
| ----------------- | ------------------------------------------ |
| `rule` / `schema` | The current rule.                          |
| `userDTO`         | The full user DTO.                         |
| `backendDTO`      | The full backend DTO.                      |
| `value`           | The validated value, if available.         |
| `path` / `paths`  | Affected path or path list.                |
| `option`          | The lazy option involved, if applicable.   |
| `code`             | Stable, machine-readable validation code.  |
| `reason`          | Technical reason for the validation error. |

Use `ctx.code` when message behavior depends on the failed validation. Codes are part of the public policy interface and are intended for programmatic comparisons. `ctx.reason` is a human-readable technical description and may contain additional details, so it should primarily be used for diagnostics or as a fallback message.

When a rule contains several constraints, they are checked in their documented implementation order and validation returns from that rule after its first failed constraint. For example, a string rule checks `regex` before `allowedValues`. The callback therefore receives `string.regex` when the format is unsafe, or `string.allowedValues` when the format is valid but the value is not in the allowlist.

## Context Codes

Context codes identify why a message callback was invoked. Type-specific codes describe value validation failures. Rule, path, and object codes describe policy-level or resolution failures.

### String Codes

| Code                      | Meaning                                      |
| ------------------------- | -------------------------------------------- |
| `string.empty`            | The value is null or empty.                  |
| `string.type`             | The value is not a string.                   |
| `string.minLength`        | The value is shorter than `minLength`.       |
| `string.maxLength`        | The value is longer than `maxLength`.        |
| `string.length`           | The value does not have the required length. |
| `string.regex`            | The value does not match `regex`.            |
| `string.eq`               | The value does not satisfy `eq`.             |
| `string.neq`              | The value does not satisfy `neq`.            |
| `string.startsWith`       | The value does not have the required prefix. |
| `string.endsWith`         | The value does not have the required suffix. |
| `string.contains`         | A required substring is missing.             |
| `string.notContains`      | A forbidden substring is present.            |
| `string.anyOf`            | No `anyOf` condition matched.                |
| `string.allowedValues`    | The value is not in `allowedValues`.         |
| `string.notAllowedValues` | The value is in `notAllowedValues`.          |

### Number Codes

| Code                                  | Meaning                                                        |
| ------------------------------------- | -------------------------------------------------------------- |
| `number.empty`                        | The value is null or empty.                                    |
| `number.format`                       | The value does not use a supported numeric format.             |
| `number.type`                         | The value cannot be interpreted as a number.                   |
| `number.integerOnly`                  | The value is not an integer.                                   |
| `number.min` / `number.max`           | The value is outside the inclusive minimum or maximum.         |
| `number.gt` / `number.gte`            | The value does not satisfy the configured lower comparison.    |
| `number.lt` / `number.lte`            | The value does not satisfy the configured upper comparison.    |
| `number.eq` / `number.neq`            | The value does not satisfy the equality comparison.            |
| `number.multipleOf`                   | The value is not a multiple of the configured number.          |
| `number.allowedValues`                | The value or range is not covered by `allowedValues`.          |
| `number.allowedValues.invalid`        | `allowedValues` is empty or cannot form valid intervals.       |
| `number.notAllowedValues`             | The value is covered by `notAllowedValues`.                    |
| `number.range.format`                 | A range input has an invalid format.                           |
| `number.range.allowedValuesRequired`  | A range input was used without `allowedValues`.                |
| `number.range.comparisonConflict`     | Range input was combined with an incompatible comparison rule. |

### Boolean and Date Codes

| Code                                      | Meaning                                                |
| ----------------------------------------- | ------------------------------------------------------ |
| `boolean.format`                          | A string or number is not a supported boolean format. |
| `boolean.type`                            | The value is not a boolean after coercion.             |
| `boolean.eq` / `boolean.neq`              | The value does not satisfy the equality comparison.    |
| `date.empty`                              | The date value is null or empty.                       |
| `date.format`                             | A date string cannot be parsed.                        |
| `date.type`                               | The value does not use a supported date type.          |
| `date.offset`                             | The date is outside the allowed offset tolerance.      |
| `date.eq`                                 | The date does not equal the configured date.           |
| `date.min` / `date.max`                   | The date is outside a configured boundary.             |
| `date.max.invalid`                        | The configured maximum date is invalid.                |
| `date.gt` / `date.gte`                    | The date does not satisfy the lower comparison.        |
| `date.lt` / `date.lte`                    | The date does not satisfy the upper comparison.        |

### Array Codes

| Code | Meaning |
| ---- | ------- |
| `array.type` | The resolved value or a traversal target has an incompatible type. |
| `array.element` | An array element is outside the supported primitive types. |
| `array.sparse` | A resolved array or traversed index has a hole. |
| `array.length` | The collection has a different element count from `length`. |
| `array.minLength` / `array.maxLength` | The element count is outside a configured bound. |
| `array.unique` | The collection contains duplicate elements. |
| `array.eq` / `array.neq` | The collection fails the configured equality comparison. |
| `array.anyOf` | The collection matches none of the alternative arrays. |
| `array.contains` | A required element is missing. |
| `array.notContains` | A forbidden element is present. |
| `array.allowedValues` | An element falls outside `allowedValues`. |
| `array.notAllowedValues` | An element occurs in `notAllowedValues`. |

### Rule, Path, and Object Codes

| Code                                      | Meaning                                                       |
| ----------------------------------------- | ------------------------------------------------------------- |
| `path.missing`                            | A configured path did not resolve and `onMissing` handled it. |
| `path.resolve`                            | A normal or multi-path expression could not be resolved.      |
| `path.joinResolve`                        | A joined path expression could not be resolved.               |
| `rule.anyMatch`                           | No resolved value satisfied an `anyMatch` rule.               |
| `rule.noneMatch`                          | A resolved value satisfied a `noneMatch` rule.                |
| `rule.allowedValues.invalid`              | `allowedValues` has an unsupported shape or entry type.       |
| `rule.notAllowedValues.invalid`           | `notAllowedValues` has an unsupported shape or entry type.    |
| `rule.allowedValues.providerException`    | The `allowedValues` provider threw an exception.               |
| `rule.notAllowedValues.providerException` | The `notAllowedValues` provider threw an exception.            |
| `object.compare`                          | An object comparison failed.                                  |
| `object.compareException`                 | An object comparison raised an exception.                     |

For aggregate rules, the callback receives the aggregate code. For example, a failed `anyMatch` rule reports `rule.anyMatch`, even when the individual values failed because of `string.regex` or `string.allowedValues`. Use separate rules when each underlying constraint needs its own final message.

## Reusable Policy Building Blocks

Policies are plain JavaScript objects. This means you can define shared variables, arrays, and helper functions first, and then assign their results to policy properties such as `allowedValues`. This is useful when the same policy should be used by an Aria Automation form action, and by the executing workflow or action.

```javascript
var allowedEnvironments = ["dev", "test", "prod"];
var allowedCpuSizes = [2, 4, 8];

function getAllowedMemorySizes(environment) {
  if (environment === "prod") {
    return [8, 16, 32, 64];
  }

  if (environment === "test") {
    return [4, 8, 16];
  }

  return [2, 4, 8];
}

var environment = userDTO.request.environment;
var allowedMemorySizes = getAllowedMemorySizes(environment);

var policy = [
  {
    path: "request.environment",
    type: "string",
    allowedValues: allowedEnvironments,
    onMissing: "fail",
    errorMessage: "Environment must be dev, test, or prod.",
  },
  {
    path: "request.size.cpu",
    type: "number",
    integerOnly: true,
    allowedValues: allowedCpuSizes,
    errorMessage: "CPU size is not allowed.",
  },
  {
    path: "request.size.memoryGb",
    type: "number",
    integerOnly: true,
    allowedValues: allowedMemorySizes,
    errorMessage: function (ctx) {
      return (
        "Memory size is not allowed for environment '" +
        environment +
        "': " +
        ctx.value +
        " GB"
      );
    },
  },
];
```

This pattern keeps the policy declarative while still allowing workflow or action specific logic to decide which values are valid for a given request.

## Complete Example

```javascript
var allowedEnvironments = ["dev", "test", "prod"];
var allowedCpuSizes = [2, 4, 8];
var deniedTags = ["forbidden", "internal-only"];

function getMemoryRange(environment) {
  if (environment === "prod") {
    return [8, 64];
  }

  return [4, 32];
}

var memoryRange = getMemoryRange(userDTO.request.environment);

var policy = [
  {
    path: "request.hostname",
    type: "string",
    trim: true,
    regex: "^[a-z][a-z0-9-]{2,29}$",
    onMissing: "fail",
    missingMessage: "Hostname is missing.",
    errorMessage: "Hostname does not match the naming convention.",
  },
  {
    path: "request.environment",
    type: "string",
    allowedValues: allowedEnvironments,
    onMissing: "fail",
    errorMessage: "Environment is not allowed.",
  },
  {
    path: "request.size.cpu",
    type: "number",
    integerOnly: true,
    allowedValues: allowedCpuSizes,
    onMissing: "fail",
    errorMessage: "CPU size is not allowed.",
  },
  {
    path: "request.size.memoryGb",
    type: "number",
    integerOnly: true,
    between: memoryRange,
    errorMessage: function () {
      return (
        "Memory must be between " +
        memoryRange[0] +
        " and " +
        memoryRange[1] +
        " GB for this environment."
      );
    },
  },
  {
    path: "request.tags[*]",
    type: "string",
    noneMatch: true,
    allowedValues: deniedTags,
    errorMessage: "At least one tag is not allowed.",
  },
  {
    type: "object",
    leftPath: "request.networks",
    rightPath: "catalog.allowedNetworks",
    objectMode: "subset",
    errorMessage: "Selected network is not allowed by the catalog.",
  },
];

var result = System.getModule("ch.org.security.validation").validateDto(
  policy,
  userDTO,
  backendDTO,
);

if (!result.valid) {
  throw result.errors.join("; ");
}

return result;
```

## Developer Notes

- Policies are plain JavaScript objects and can be built dynamically inside a action or workflow.
- Policies can be reused across multiple validation calls. The validator works on internal deep clones of rule objects before normalizing fields such as `allowedValues`.
- Error messages are deduplicated. The same error message appears only once.
- Always set `onMissing: "fail"` for required fields.
- Prefer explicit paths for arrays, such as `items[*].name`. With `strictPath: true`, accidentally imprecise paths can be detected early.

## Design Choice: Single Action

The validator is intentionally packaged as a single self-contained Action. While the file is larger than a typical workflow helper script, this keeps deployment, versioning, and reuse simple in Aria Orchestrator environments.

The size comes from centralizing validation behavior, path resolution, type handling, object comparison, and message handling in one dependency-free implementation. Consumers are expected to use the declarative policy interface rather than modifying internal helper functions directly.

Splitting the internal helpers into multiple Actions would make some functions reusable in isolation, but it would also introduce Action dependencies, version coordination, and additional import/export overhead. For this use case, a tested single-Action library is the more portable option.

## Testing

The validator itself has no Node.js dependency. The repository includes an optional dependency-free Node.js test runner so developers can execute validation cases directly from VSCode or a terminal.

```powershell
node tests/run-tests.js
```

In VSCode, use:

```text
Terminal -> Run Task -> Run DTO Validator Tests
```

The test cases in `tests/cases` are plain JSON files. They can also be copied into Aria Orchestrator Scriptable Tasks or test workflows or actions if developers prefer validating behavior directly in the Aria runtime.

## AI Disclosure

The concept, architecture, validation model, expected behavior, API design, and
functional requirements of this project were conceived and defined by the
author for use in VCF Orchestrator.

The implementation and project-specific automated tests were generated
entirely using AI based on these requirements and design decisions.

The generated implementation was validated through automated tests and
functional verification. Selected parts of the source code were also reviewed
by the author. The software is currently in production use.

The documentation was created with AI assistance and reviewed by the author.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE) for details.

VMware Aria, VMware Aria Automation, and VMware Aria Orchestrator are trademarks or registered trademarks of their respective owners. This project is not affiliated with, endorsed by, or sponsored by VMware/broadcom.
