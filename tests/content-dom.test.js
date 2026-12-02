const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function fakeElement(tag, attributes = {}, options = {}) {
  return {
    tagName: tag.toUpperCase(),
    disabled: Boolean(options.disabled),
    isContentEditable: Boolean(options.isContentEditable),
    getAttribute(name) { return attributes[name] ?? null; },
    querySelector() { return options.nested || null; }
  };
}

const context = vm.createContext({ console });
const source = fs.readFileSync(path.join(__dirname, "..", "content-dom.js"), "utf8");
vm.runInContext(source, context, { filename: "content-dom.js" });

const input = fakeElement("input", { type: "text" });
const textarea = fakeElement("textarea");
const password = fakeElement("input", { type: "password" });
const number = fakeElement("input", { type: "number" });
const disabledInput = fakeElement("input", { type: "text" }, { disabled: true });
const buttonWithValue = fakeElement("button", { role: "button" });
buttonWithValue.value = "";
const visualTextbox = fakeElement("div", { role: "textbox" });
const editable = fakeElement("div", { role: "textbox", contenteditable: "true" }, { isContentEditable: true });
const wrapper = fakeElement("div", { role: "textbox" }, { nested: input });

context.fixture = { input, textarea, password, number, disabledInput, buttonWithValue, visualTextbox, editable, wrapper };
assert.equal(vm.runInContext("DuoSolverDom.isStrictWritableTarget(fixture.input)", context), true);
assert.equal(vm.runInContext("DuoSolverDom.isStrictWritableTarget(fixture.textarea)", context), true);
assert.equal(vm.runInContext("DuoSolverDom.isStrictWritableTarget(fixture.password)", context), false);
assert.equal(vm.runInContext("DuoSolverDom.isSensitiveInput(fixture.password)", context), true);
assert.equal(vm.runInContext("DuoSolverDom.isStrictWritableTarget(fixture.number)", context), false);
assert.equal(vm.runInContext("DuoSolverDom.isStrictWritableTarget(fixture.disabledInput)", context), false);
assert.equal(vm.runInContext("DuoSolverDom.isStrictWritableTarget(fixture.buttonWithValue)", context), false);
assert.equal(vm.runInContext("DuoSolverDom.isStrictWritableTarget(fixture.visualTextbox)", context), false);
assert.equal(vm.runInContext("DuoSolverDom.isStrictWritableTarget(fixture.editable)", context), true);
assert.equal(vm.runInContext("DuoSolverDom.resolveDirectWritableTarget(fixture.wrapper) === fixture.input", context), true);

console.log("content DOM tests: ok");

context.fixture.input.readOnly = true;
assert.equal(vm.runInContext('DuoSolverDom.isStrictWritableTarget(fixture.input)', context), false);

context.fixture.editable.parentElement = { isContentEditable: true };
assert.equal(vm.runInContext('DuoSolverDom.isStrictWritableTarget(fixture.editable)', context), true, 'explicit contenteditable hosts remain valid inside an editable sentence');
