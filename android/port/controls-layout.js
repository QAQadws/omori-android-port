/* Position gameplay controls within the safe viewport, independently of the game canvas. */
(function () {
    'use strict';

    const storageKey = 'omori.touchLayout.v1';
    const clamp = (value, low, high) => Math.max(low, Math.min(value, high));
    const groupIds = ['dpad', 'facepad'];
    const firstSize = 75, lastSize = 150, sizeStep = 5;
    // WebView can round two abutting edges differently at fractional display densities.
    const edgeTolerance = 0.05;
    const defaults = () => ({opacity: 65, sizes: {dpad: 100, facepad: 100}, positions: {}});
    const copy = layout => ({opacity: layout.opacity, sizes: Object.assign({}, layout.sizes),
        positions: Object.assign({}, layout.positions)});

    function load(targets, legacyFace) {
        const layout = defaults();
        try {
            const data = JSON.parse(localStorage.getItem(storageKey));
            if (!data) return layout;
            if (Number.isFinite(data.opacity)) layout.opacity = clamp(Math.round(data.opacity), 0, 100);
            for (const id of groupIds) {
                const size = data.sizes && data.sizes[id];
                if (Number.isFinite(size)) layout.sizes[id] = clamp(Math.round(size / sizeStep) * sizeStep, firstSize, lastSize);
            }
            // Earlier layouts allowed each face button to be placed separately.
            for (const id of [...targets.keys(), 'button-0', 'button-1', 'button-2', 'button-3']) {
                const p = data.positions && data.positions[id];
                if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
                    const point = {x: clamp(p.x, 0, 1), y: clamp(p.y, 0, 1)};
                    if (targets.has(id)) layout.positions[id] = point;
                    else legacyFace.set(Number(id.slice('button-'.length)), point);
                }
            }
            if (layout.positions.facepad) legacyFace.clear();
        } catch (error) { /* Storage may be unavailable or contain an older layout. */ }
        return layout;
    }

    function make(tag, className, parent) {
        const node = document.createElement(tag);
        node.className = className;
        if (tag === 'button') node.type = 'button';
        parent.appendChild(node);
        return node;
    }

    function makeRange(panel, className, min, max, step) {
        const label = make('label', 'layout-range ' + className, panel);
        const caption = make('span', 'layout-caption', label);
        const input = make('input', 'layout-slider', label);
        input.type = 'range';
        input.min = min;
        input.max = max;
        input.step = step;
        const output = make('output', 'layout-value', label);
        return {caption, input, output};
    }

    function showPercent(range, percent) {
        range.input.value = String(percent);
        range.output.value = percent + '%';
        range.input.setAttribute('aria-valuetext', range.output.value);
    }

    function activate(button, action) {
        let pointer = null;
        button.addEventListener('pointerdown', event => {
            if (pointer !== null || event.button !== 0) return;
            pointer = event.pointerId;
            button.setPointerCapture(pointer);
            event.preventDefault();
        });
        button.addEventListener('pointerup', event => {
            if (pointer !== event.pointerId) return;
            pointer = null;
            const r = button.getBoundingClientRect();
            if (event.clientX >= r.left && event.clientX < r.right &&
                event.clientY >= r.top && event.clientY < r.bottom) action();
        });
        button.addEventListener('lostpointercapture', event => {
            if (pointer === event.pointerId) pointer = null;
        });
        // WebView may omit or delay the compatibility click after a touch.
        // Keep normal keyboard and accessibility activation as a separate path.
        button.addEventListener('click', event => {
            if (event.detail === 0 && !event.pointerType && !(event.sourceCapabilities && event.sourceCapabilities.firesTouchEvents)) action();
        });
        return () => {
            if (pointer !== null && button.hasPointerCapture(pointer)) button.releasePointerCapture(pointer);
            pointer = null;
        };
    }

    function install(root, clearEditorInput) {
        const targets = new Map(Array.from(root.querySelectorAll('[data-layout-id]'),
            el => [el.dataset.layoutId, el]));
        const tools = root.querySelector('.control-tools');
        const settings = make('button', 'layout-toggle', tools);
        settings.tabIndex = -1;
        settings.innerHTML = '<span class="cap" aria-hidden="true"><i class="layout-icon"></i></span>';
        const safe = make('div', 'layout-safe-area', root);
        safe.setAttribute('aria-hidden', 'true');
        const panel = make('section', 'layout-panel', root);
        panel.id = 'omori-layout-panel';
        panel.hidden = true;
        settings.setAttribute('aria-controls', panel.id);
        const heading = make('div', 'layout-heading', panel);
        const hint = make('span', 'layout-hint', heading);
        const dock = make('button', 'layout-dock', heading);
        const opacity = makeRange(panel, 'layout-opacity', 0, 100, 1);
        const sizeRanges = {
            dpad: makeRange(panel, 'layout-size-dpad', firstSize, lastSize, sizeStep),
            facepad: makeRange(panel, 'layout-size-face', firstSize, lastSize, sizeStep)
        };
        const actions = make('div', 'layout-actions', panel);
        const reset = make('button', 'layout-reset', actions);
        const discard = make('button', 'layout-cancel', actions);
        const done = make('button', 'layout-done', actions);

        const legacyFace = new Map();
        let saved = load(targets, legacyFace);
        let current = saved;
        let editing = false;
        let moving;
        const spacers = new Map();

        function labels() {
            const locale = (window.LanguageManager && LanguageManager._language) || navigator.language;
            const zh = /^(sc|ch|zh)/i.test(locale);
            const name = zh ? '调整触控布局' : 'Edit touch layout';
            const toolbarLabel = panel.hidden ? (zh ? '显示布局工具栏' : 'Show layout toolbar')
                : (zh ? '收起布局工具栏' : 'Hide layout toolbar');
            settings.title = editing ? toolbarLabel : name;
            settings.setAttribute('aria-label', settings.title);
            settings.setAttribute('aria-expanded', String(!panel.hidden));
            panel.setAttribute('aria-label', name);
            hint.textContent = zh ? '按住按键拖动' : 'Drag buttons to move them';
            opacity.caption.textContent = zh ? '按键不透明度' : 'Button opacity';
            sizeRanges.dpad.caption.textContent = zh ? '十字键大小' : 'D-pad size';
            sizeRanges.facepad.caption.textContent = zh ? 'ABXY 大小' : 'ABXY size';
            for (const range of [opacity, sizeRanges.dpad, sizeRanges.facepad]) {
                range.input.setAttribute('aria-label', range.caption.textContent);
            }
            reset.textContent = zh ? '恢复默认' : 'Reset layout';
            discard.textContent = zh ? '取消' : 'Cancel';
            done.textContent = zh ? '完成' : 'Done';
            const bottom = panel.classList.contains('is-bottom');
            dock.textContent = bottom ? '↑' : '↓';
            dock.title = zh ? (bottom ? '工具栏移到顶部' : '工具栏移到底部')
                : (bottom ? 'Move toolbar to top' : 'Move toolbar to bottom');
            dock.setAttribute('aria-label', dock.title);
        }

        function applyOpacity() {
            root.style.setProperty('--control-opacity', String(current.opacity / 100));
            root.style.setProperty('--edit-opacity', String(Math.max(.2, current.opacity / 100)));
            showPercent(opacity, current.opacity);
        }

        function applySize(id) {
            targets.get(id).style.setProperty('--pad-scale', String(current.sizes[id] / 100));
            showPercent(sizeRanges[id], current.sizes[id]);
        }

        function limits(el) {
            const area = safe.getBoundingClientRect();
            const box = el.getBoundingClientRect();
            return {left: area.left, top: area.top, width: box.width, height: box.height,
                dx: Math.max(0, area.width - box.width), dy: Math.max(0, area.height - box.height),
                fits: box.width <= area.width + edgeTolerance && box.height <= area.height + edgeTolerance};
        }

        function clearOf(x, y, width, height, rect) {
            return x + width <= rect.left + edgeTolerance || x >= rect.right - edgeTolerance ||
                y + height <= rect.top + edgeTolerance || y >= rect.bottom - edgeTolerance;
        }

        function fit(x, y, area, reserved) {
            if (!area.fits) return;
            const right = area.left + area.dx, bottom = area.top + area.dy;
            x = clamp(x, area.left, right);
            y = clamp(y, area.top, bottom);
            const available = (px, py) => reserved.every(rect => clearOf(px, py, area.width, area.height, rect));
            if (available(x, y)) return {x, y};
            // Every nearest free position uses the intended coordinate or an
            // obstacle edge on each axis. Combining both axes also finds gaps
            // that cannot be reached by a single horizontal or vertical shift.
            const columns = new Set([x]), rows = new Set([y]);
            for (const rect of reserved) {
                columns.add(clamp(rect.left - area.width, area.left, right));
                columns.add(clamp(rect.right, area.left, right));
                rows.add(clamp(rect.top - area.height, area.top, bottom));
                rows.add(clamp(rect.bottom, area.top, bottom));
            }
            let nearest, bestDistance = Infinity;
            for (const px of columns) for (const py of rows) {
                const distance = (px - x) ** 2 + (py - y) ** 2;
                if (distance < bestDistance && available(px, py)) {
                    nearest = {x: px, y: py};
                    bestDistance = distance;
                }
            }
            return nearest;
        }

        function relative(x, y, area, pad = true) {
            const point = (!pad && fit(x, y, area, [tools.getBoundingClientRect()])) ||
                {x: clamp(x, area.left, area.left + area.dx), y: clamp(y, area.top, area.top + area.dy)};
            return {x: area.dx ? (point.x - area.left) / area.dx : 0,
                y: area.dy ? (point.y - area.top) / area.dy : 0};
        }

        function migrateFacePosition() {
            if (!legacyFace.size) return;
            const group = targets.get('facepad');
            const button = Array.from(group.children).find(el => el.getBoundingClientRect().width > 0);
            if (!button) return; // A collapsed overlay has no geometry. Retry on the next reveal.
            const groupArea = limits(group), buttonArea = limits(button);
            // A/B/X/Y sit south/east/west/north. Each old position implies a group
            // origin; their mean keeps the fixed diamond as close as possible to the saved keys.
            const anchors = [[0.5, 1], [1, 0.5], [0, 0.5], [0.5, 0]];
            let x = 0, y = 0;
            for (const [index, pos] of legacyFace) {
                x += buttonArea.left + pos.x * buttonArea.dx - anchors[index][0] * (groupArea.width - buttonArea.width);
                y += buttonArea.top + pos.y * buttonArea.dy - anchors[index][1] * (groupArea.height - buttonArea.height);
            }
            const pos = relative(x / legacyFace.size, y / legacyFace.size, groupArea);
            saved.positions.facepad = pos;
            current.positions.facepad = pos;
            legacyFace.clear();
        }

        function place(el, point) {
            el.style.setProperty('--control-x', point.x + 'px');
            el.style.setProperty('--control-y', point.y + 'px');
            el.classList.add('is-positioned');
        }

        function resetPosition(el) {
            el.classList.remove('is-positioned');
            el.style.removeProperty('--control-x');
            el.style.removeProperty('--control-y');
        }

        function preparePosition(id, el) {
            const pos = current.positions[id];
            let spacer = spacers.get(id);
            if (!pos) {
                resetPosition(el);
                if (spacer) {
                    spacer.remove();
                    spacers.delete(id);
                }
                return;
            }
            if (spacer) spacer.hidden = el.hidden;
            if (!el.getBoundingClientRect().width) return;
            const area = limits(el);
            if (el.parentElement.classList.contains('shoulders')) {
                if (!spacer) {
                    spacer = document.createElement('span');
                    spacer.className = 'layout-spacer';
                    spacer.setAttribute('aria-hidden', 'true');
                    spacer.style.gridArea = getComputedStyle(el).gridArea;
                    el.before(spacer);
                    spacers.set(id, spacer);
                }
                spacer.style.width = area.width + 'px';
                spacer.style.height = area.height + 'px';
            }
            const point = {x: area.left + pos.x * area.dx, y: area.top + pos.y * area.dy};
            // Take moved buttons out of the grid before measuring fixed buttons.
            place(el, point);
            return {el, area, point};
        }

        function positionControls(bounds) {
            const moved = [];
            for (const [id, el] of targets) {
                if (groupIds.includes(id)) continue;
                const placement = preparePosition(id, el);
                if (placement) moved.push(placement);
            }
            const reserved = [tools.getBoundingClientRect(), ...Array.from(
                root.querySelectorAll('.shoulders button:not([hidden]):not(.is-positioned)'), el => el.getBoundingClientRect())];
            for (const [index, rect] of reserved.entries()) {
                if (rect.left < bounds.left - edgeTolerance || rect.right > bounds.right + edgeTolerance ||
                    rect.top < bounds.top - edgeTolerance || rect.bottom > bounds.bottom + edgeTolerance ||
                    !reserved.slice(0, index).every(other => clearOf(rect.left, rect.top, rect.width, rect.height, other))) return false;
            }
            // Resolve compressed positions for this viewport without rewriting the saved layout.
            for (const {el, area, point} of moved) {
                const available = fit(point.x, point.y, area, reserved);
                if (!available) return false;
                place(el, available);
                reserved.push(el.getBoundingClientRect());
            }
            for (const id of groupIds) {
                const el = targets.get(id);
                const pos = current.positions[id];
                resetPosition(el);
                // On narrow viewports, preserve the saved size by shifting first.
                // Reduce it only when neither the default nor a moved pad fits.
                let found = false;
                for (const scale of [1, .85, .7, .55, .4]) {
                    el.style.setProperty('--pad-scale', String(current.sizes[id] / 100 * scale));
                    const box = el.getBoundingClientRect();
                    const area = limits(el);
                    const x = pos ? area.left + pos.x * area.dx : box.left;
                    const y = pos ? area.top + pos.y * area.dy : box.top;
                    const point = fit(x, y, area, reserved);
                    if (!point) continue;
                    if (pos || point.x !== box.left || point.y !== box.top) place(el, point);
                    reserved.push(el.getBoundingClientRect());
                    found = true;
                    break;
                }
                if (!found) return false;
            }
            return true;
        }

        function sizeCompactLayout(bounds) {
            const halfWidth = Math.min(innerWidth / 2 - bounds.left, bounds.right - innerWidth / 2);
            // Four columns per side fit both rows of the expanded remapping header.
            // Leave room below those rows for one pad per side at the largest setting.
            const cell = Math.max(0, Math.floor(Math.min(halfWidth / 4, bounds.height / 4, 40)));
            const diameter = Math.max(0, Math.floor(Math.min(halfWidth, bounds.height - 2 * cell - 2)));
            root.style.setProperty('--header-touch-size', cell + 'px');
            root.style.setProperty('--compact-pad-diameter', diameter * 100 / lastSize + 'px');
            root.style.setProperty('--compact-top', bounds.top + 'px');
            root.style.setProperty('--compact-right', innerWidth - bounds.right + 'px');
            root.style.setProperty('--compact-bottom', innerHeight - bounds.bottom + 'px');
            root.style.setProperty('--compact-left', bounds.left + 'px');
        }

        function updatePositions() {
            const bounds = safe.getBoundingClientRect();
            if (root.classList.contains('is-collapsed')) {
                // Keep the reveal button at the same coordinate when hiding the overlay.
                if (root.classList.contains('is-compact-layout')) sizeCompactLayout(bounds);
                return;
            }
            root.classList.remove('is-compact-layout');
            root.style.removeProperty('--header-touch-size');
            if (positionControls(bounds)) return;

            sizeCompactLayout(bounds);
            root.classList.add('is-compact-layout');
            if (positionControls(bounds)) return;

            // The compact corners always fit. Use them if custom positions still
            // block a control, keeping the saved layout for larger viewports.
            for (const el of targets.values()) resetPosition(el);
            for (const spacer of spacers.values()) spacer.remove();
            spacers.clear();
            for (const id of groupIds) applySize(id);
        }

        function refresh() {
            labels();
            applyOpacity();
            groupIds.forEach(applySize);
            migrateFacePosition();
            updatePositions();
        }

        function releaseDrag() {
            if (!moving) return;
            const {el, pointer} = moving;
            moving = null;
            el.classList.remove('is-dragging');
            if (root.hasPointerCapture(pointer)) root.releasePointerCapture(pointer);
        }

        function showToolbar(visible) {
            releaseDrag();
            const previousFocus = document.activeElement;
            panel.hidden = !visible;
            labels();
            if (!visible && panel.contains(previousFocus)) settings.focus();
        }

        function open() {
            if (editing || root.classList.contains('is-collapsed')) return;
            clearEditorInput();
            editing = true;
            current = copy(saved);
            root.classList.add('is-editing');
            settings.tabIndex = 0;
            panel.classList.remove('is-bottom');
            showToolbar(true);
            refresh();
        }

        function close(save, consumedKeyCode) {
            if (!editing) return;
            releaseDrag();
            if (save) {
                saved = current;
                try { localStorage.setItem(storageKey, JSON.stringify(saved)); } catch (error) {}
            }
            current = saved;
            editing = false;
            panel.hidden = true;
            settings.tabIndex = -1;
            root.classList.remove('is-editing');
            clearEditorInput(consumedKeyCode);
            refresh();
            if (panel.contains(document.activeElement) || document.activeElement === settings) document.activeElement.blur();
        }

        const releaseButtons = [
            activate(settings, () => editing ? showToolbar(panel.hidden) : open()),
            activate(discard, () => close(false)),
            activate(done, () => close(true)),
            activate(reset, () => { releaseDrag(); current = defaults(); refresh(); }),
            activate(dock, () => { panel.classList.toggle('is-bottom'); labels(); })
        ];
        const activeRanges = new Map();
        panel.addEventListener('pointerdown', event => {
            if (event.target.type === 'range') activeRanges.set(event.target, {pointer:event.pointerId});
        });
        for (const type of ['pointerup', 'pointercancel']) {
            window.addEventListener(type, event => {
                for (const [range, drag] of activeRanges) if (drag.pointer === event.pointerId) activeRanges.delete(range);
            }, true);
        }
        panel.addEventListener('touchmove', event => {
            if (Array.from(event.changedTouches).some(touch => {
                const drag = activeRanges.get(touch.target);
                return drag && drag.interrupted;
            })) event.preventDefault();
        }, {capture:true, passive:false});
        panel.addEventListener('mousemove', event => {
            const drag = activeRanges.get(event.target);
            if (drag && drag.interrupted) event.preventDefault();
        }, true);
        function releasePointers() {
            releaseDrag();
            for (const release of releaseButtons) release();
            for (const drag of activeRanges.values()) drag.interrupted = true;
        }
        opacity.input.addEventListener('input', () => { current.opacity = Number(opacity.input.value); applyOpacity(); });
        for (const id of groupIds) {
            sizeRanges[id].input.addEventListener('input', () => {
                const el = targets.get(id);
                const before = el.getBoundingClientRect();
                current.sizes[id] = Number(sizeRanges[id].input.value);
                applySize(id);
                if (current.positions[id]) {
                    // Resize a moved group around its center. Unmoved groups keep their corner anchor.
                    const area = limits(el);
                    current.positions[id] = relative(before.left + (before.width - area.width) / 2,
                        before.top + (before.height - area.height) / 2, area);
                }
                updatePositions();
            });
        }

        root.addEventListener('pointerdown', event => {
            if (!editing || panel.contains(event.target) || settings.contains(event.target)) return;
            event.stopPropagation();
            event.preventDefault();
            if (moving || event.button !== 0) return;
            const el = event.target.closest('[data-layout-id]');
            if (!el || !targets.has(el.dataset.layoutId)) return;
            const rect = el.getBoundingClientRect();
            moving = {el, pointer: event.pointerId, grabX: event.clientX - rect.left, grabY: event.clientY - rect.top};
            el.classList.add('is-dragging');
            root.setPointerCapture(event.pointerId);
        }, true);
        root.addEventListener('pointermove', event => {
            if (!moving || moving.pointer !== event.pointerId) return;
            event.stopPropagation();
            const {el, grabX, grabY} = moving;
            const area = limits(el);
            const id = el.dataset.layoutId;
            current.positions[id] = relative(event.clientX - grabX, event.clientY - grabY, area, groupIds.includes(id));
            updatePositions();
        }, true);
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
            root.addEventListener(type, event => {
                if (moving && moving.pointer === event.pointerId) {
                    event.stopPropagation();
                    releaseDrag();
                }
            }, true);
        }
        // Let MV see key releases for keys that were already down when editing began.
        panel.addEventListener('keydown', event => event.stopPropagation());
        settings.addEventListener('keydown', event => { if (editing) event.stopPropagation(); });
        root.addEventListener('click', event => {
            if (editing && !panel.contains(event.target) && !settings.contains(event.target)) {
                event.preventDefault();
                event.stopPropagation();
            }
        }, true);
        window.addEventListener('keydown', event => {
            if (editing && event.key === 'Escape') {
                event.preventDefault();
                event.stopImmediatePropagation();
                if (!event.repeat) close(false, event.keyCode);
            }
        }, true);
        let viewport = safe.getBoundingClientRect();
        function refreshViewport() {
            const next = safe.getBoundingClientRect();
            if (next.width !== viewport.width || next.height !== viewport.height ||
                next.left !== viewport.left || next.top !== viewport.top) releasePointers();
            viewport = next;
            refresh();
        }
        if (window.ResizeObserver) new ResizeObserver(refreshViewport).observe(safe);
        else window.addEventListener('resize', refreshViewport);
        refresh();
        return {isEditing: () => editing, cancel: () => close(false), refresh, releasePointers};
    }

    window.OmoriControlLayout = {install};
})();
