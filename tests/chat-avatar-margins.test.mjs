import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = (name) => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');

test('private and group chat threads use one mirrored inline pad', () => {
  const layout = css('AppLayoutBase.css') + css('ChatMessageList.css');
  const circle = css('CompanionCircle.css');
  // A single pad derived from both safe-area insets, so left/right avatar
  // distance to the screen edge is identical even with a landscape notch.
  assert.match(layout, /--qj-chat-pad-inline:max\(var\(--qj-gutter\),var\(--qj-safe-left\),var\(--qj-safe-right\)\)/);
  assert.match(layout, /\.qj-chat\{padding:var\(--ui-section-gap\) var\(--qj-chat-pad-inline\)/);
  assert.match(circle, /\.qj-circle-messages\{[^}]*padding:var\(--space-2\) var\(--qj-chat-pad-inline\) var\(--space-3\)/);
});

// The grip is a floating overlay (draggable); reserving its width on one
// side only is what pushed the avatar out; both sides now share one pad.
// (that one-sided reserve is what pushed the user's avatar away from the screen edge.
test('docked quick grip does not reserve a one-sided chat gutter', () => {
  const shade = css('HomeShade.css');
  assert.doesNotMatch(shade, /data-quick-edge[^\n]*\.qj-chat\{padding-inline/);
  assert.doesNotMatch(shade, /--qj-rail-grip-size\)\)\}/);
});

test('selecting mode insets both sides equally in private and group chat', () => {
  assert.match(css('AppLayoutLayers.css'), /\.qj-message\.selecting\{[^}]*padding-inline:calc\(var\(--space-6\) \+ var\(--space-2\)\)/);
  assert.match(css('CompanionCircle.css'), /\.qj-circle-message\.selecting\{[^}]*padding-inline:var\(--space-6\)/);
});
