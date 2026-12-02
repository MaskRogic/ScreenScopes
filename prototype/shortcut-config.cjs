'use strict';

const SHORTCUT_ACTIONS = Object.freeze(['pause', 'select', 'bars', 'toggle-top']);
const SHORTCUT_MODIFIERS = Object.freeze(['Ctrl', 'Alt', 'Shift', 'Meta']);
const SHORTCUT_MODIFIER_SET = new Set(SHORTCUT_MODIFIERS);

function createShortcutConfig(input = {}) {
  const bindings = {};
  for (const action of SHORTCUT_ACTIONS) {
    const value = input.bindings?.[action];
    bindings[action] = value == null || value === '' ? null : normalizeAccelerator(value);
  }
  return { schemaVersion: 1, bindings };
}

function normalizeAccelerator(value) {
  if (typeof value !== 'string') throw new Error('快捷键必须是字符串');
  const accelerator = value.trim();
  if (!accelerator || accelerator.length > 64 || /\s/.test(accelerator)) throw new Error('快捷键格式无效');
  const parts = accelerator.split('+');
  const key = parts.pop();
  if (!key || !parts.length || parts.some(modifier => !SHORTCUT_MODIFIER_SET.has(modifier)) || new Set(parts).size !== parts.length) {
    throw new Error('快捷键必须包含至少一个 Ctrl/Alt/Shift/Meta 修饰键');
  }
  if (SHORTCUT_MODIFIER_SET.has(key)) throw new Error('快捷键必须包含可触发的按键');
  return accelerator;
}

function validateShortcutConfig(config) {
  if (!config || config.schemaVersion !== 1 || !config.bindings || typeof config.bindings !== 'object') throw new Error('快捷键配置格式无效');
  const seen = new Set();
  for (const action of SHORTCUT_ACTIONS) {
    if (!(action in config.bindings)) throw new Error(`快捷键缺少动作: ${action}`);
    if (config.bindings[action] != null) {
      const accelerator = normalizeAccelerator(config.bindings[action]);
      if (seen.has(accelerator)) throw new Error(`快捷键重复: ${accelerator}`);
      seen.add(accelerator);
    }
  }
  return true;
}

module.exports = { SHORTCUT_ACTIONS, SHORTCUT_MODIFIERS, createShortcutConfig, normalizeAccelerator, validateShortcutConfig };
