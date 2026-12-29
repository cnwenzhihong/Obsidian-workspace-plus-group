const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../main.js"), "utf8");
const pluginClass = source.slice(source.indexOf("class WorkspacesPlus extends"), source.indexOf("module.exports = WorkspacesPlus;"));
const focus = "workspace-plus-group-folder-focus";
const hidden = focus + "-hidden";

function element(...classes) {
    const names = new Set(classes);
    return {
        dataset: {}, children: [], querySelectorAll: () => [],
        classList: {
            add: name => names.add(name),
            remove: (...list) => list.forEach(name => names.delete(name)),
            contains: name => names.has(name),
            toggle: (name, on) => on ? names.add(name) : names.delete(name),
        },
    };
}

function mountDay(container, target, children = []) {
    const sibling = element();
    const rows = [target, sibling, ...children];
    const title = { getAttribute: () => "Notes/Day", closest: () => target };
    target.querySelectorAll = () => children;
    container.querySelectorAll = selector => {
        if (selector === ".nav-folder-title") return [title];
        if (selector === ".nav-folder, .nav-file") return rows;
        return rows.filter(el => selector.split(", ").some(name => el.classList.contains(name.slice(1))));
    };
    return sibling;
}

function fixture() {
    const pending = [];
    const schedule = fn => pending.push(fn);
    class TFolder {}
    const Plugin = vm.runInNewContext(pluginClass + "\nWorkspacesPlus", {
        obsidian: { Plugin: class {}, TFolder }, Element: class {},
        document: { body: element() }, window: { setTimeout: schedule },
        setTimeout: schedule, requestAnimationFrame: schedule,
    });
    // Use the real focus methods without loading Obsidian or the plugin constructor.
    const plugin = Object.create(Plugin.prototype);
    const settings = { folderFocusPath: "Notes/Day" };
    const fileItems = {};
    const scroll = { calls: 0, invalidateAll() { this.calls++; } };
    const containerEl = element();
    const leaves = [{ view: { containerEl, fileItems, tree: { infinityScroll: scroll } } }];
    plugin.utils = { activeWorkspaceSettings: () => settings };
    plugin.app = {
        workspace: { getLeavesOfType: () => leaves },
        vault: { getAbstractFileByPath: path => Object.assign(new TFolder(), { path, children: [] }) },
    };
    for (const path of ["/", "Notes", "Notes/Day", "Notes/Day2", "Notes/Day2/a.md"]) {
        fileItems[path] = { file: { path }, el: element(), info: { computed: true } };
    }
    return { plugin, settings, fileItems, containerEl, scroll, leaves, pending };
}

test("focus includes detached notes and ancestors, but excludes a similarly named sibling", () => {
    const { plugin, fileItems, containerEl, scroll } = fixture();
    const notes = Array.from({ length: 10 }, (_, i) => {
        const el = i < 5 ? element() : element(hidden);
        fileItems[`Notes/Day/${i}.md`] = { el, info: { computed: true } };
        return el;
    });
    mountDay(containerEl, fileItems["Notes/Day"].el, notes.slice(0, 5));
    plugin.applyFolderFocus();
    assert.equal(notes.filter(el => !el.classList.contains(hidden)).length, 10);
    assert.ok(fileItems["Notes/Day"].el.classList.contains(focus + "-target"));
    for (const key of ["/", "Notes"]) assert.ok(fileItems[key].el.classList.contains(focus + "-ancestor"));
    for (const key of ["Notes/Day2", "Notes/Day2/a.md"]) assert.ok(fileItems[key].el.classList.contains(hidden));
    assert.equal(scroll.calls, 1);
    assert.ok(Object.values(fileItems).every(item => !item.info.computed));
});

test("unchanged retries leave cached measurements alone, even after the debounce interval", () => {
    const { plugin, fileItems, scroll, pending } = fixture();
    plugin.applyFolderFocus();
    const row = fileItems["Notes/Day"];
    row.info.computed = true;
    for (const callback of pending.splice(0)) callback();
    plugin.applyFolderFocus();
    assert.equal(scroll.calls, 1);
    assert.equal(row.info.computed, true);
});

test("switching workspace immediately changes focus and clearing restores detached rows", () => {
    const { plugin, settings, fileItems, containerEl, scroll } = fixture();
    plugin.applyFolderFocus();
    settings.folderFocusPath = "Notes/Day2";
    plugin.applyFolderFocus();
    assert.ok(fileItems["Notes/Day"].el.classList.contains(hidden));
    assert.ok(!fileItems["Notes/Day2/a.md"].el.classList.contains(hidden));
    settings.folderFocusPath = "";
    plugin.applyFolderFocus();
    assert.ok(!containerEl.classList.contains(focus));
    assert.equal(containerEl.dataset.folderFocusPath, undefined);
    assert.ok(!fileItems["Notes/Day"].el.classList.contains(hidden));
    assert.ok(!fileItems["Notes/Day2"].el.classList.contains(focus + "-target"));
    plugin.clearFolderFocusClasses();
    assert.equal(scroll.calls, 3);
});

test("an earlier retry cannot unlock a newer focus on the same folder", () => {
    const { plugin, leaves, settings, pending } = fixture();
    const reveals = [];
    leaves[0].view.revealInFolder = folder => reveals.push(folder.path);
    plugin.applyFolderFocus();
    const firstTimers = pending.splice(0);
    settings.folderFocusPath = "Notes/Day2";
    plugin.applyFolderFocus();
    settings.folderFocusPath = "Notes/Day";
    plugin.applyFolderFocus();
    for (const callback of firstTimers) callback();
    plugin.applyFolderFocus();
    assert.deepEqual(reveals, ["Notes/Day", "Notes/Day2", "Notes/Day"]);
});

test("a legacy explorer still filters mounted rows alongside a virtualized explorer", () => {
    const { plugin, leaves, fileItems } = fixture();
    const target = element();
    const containerEl = element();
    const other = mountDay(containerEl, target);
    leaves.push({ view: { containerEl } });
    plugin.applyFolderFocus();
    assert.ok(other.classList.contains(hidden));
    assert.ok(!target.classList.contains(hidden));
    assert.ok(fileItems["Notes/Day2"].el.classList.contains(hidden));
    plugin.clearFolderFocusClasses();
    assert.ok(!other.classList.contains(hidden));
});

test("an older explorer releases its previous filter while the next folder is mounting", () => {
    const { plugin, settings, leaves } = fixture();
    const containerEl = element();
    const other = mountDay(containerEl, element());
    leaves.push({ view: { containerEl } });
    plugin.applyFolderFocus();
    assert.ok(other.classList.contains(hidden));
    settings.folderFocusPath = "Notes/Day2";
    plugin.applyFolderFocus();
    assert.ok(!other.classList.contains(hidden));
    assert.equal(containerEl.dataset.folderFocusPath, undefined);
});

test("unloading removes stale classes and queued retries cannot reapply focus", () => {
    const { plugin, fileItems, containerEl, pending } = fixture();
    plugin.settings = {};
    plugin.flushExplorerFoldState = () => {};
    plugin.applyFolderFocus();
    const detached = fileItems["Notes/Day2"].el;
    detached.classList.add(hidden);
    plugin.onunload();
    for (const callback of pending.splice(0)) callback();
    assert.ok(!containerEl.classList.contains(focus));
    assert.ok(!detached.classList.contains(hidden));
    // A stale layout-change callback must leave a newly loaded instance's filter alone.
    containerEl.classList.add(focus);
    plugin.applyFolderFocus();
    assert.ok(containerEl.classList.contains(focus));
});
