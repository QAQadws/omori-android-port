/* Draw full-resolution MV sprites and scrolling backgrounds on smaller mobile GPUs. */
(function () {
    'use strict';
    const limits = new WeakMap();
    const sheets = new WeakMap();
    const pieces = new WeakMap();
    const subtreeUsers = new WeakMap();
    const renderSprite = Sprite.prototype._renderWebGL;

    function sheetFor(base, limit) {
        const border = base.scaleMode === PIXI.SCALE_MODES.LINEAR ? 1 : 0;
        const key = limit + ':' + border;
        let sizes = sheets.get(base);
        if (!sizes) { sizes = new Map(); sheets.set(base, sizes); }
        if (sizes.has(key)) return sizes.get(key);
        const pages = new Map();
        const invalidate = () => { for (const page of pages.values()) page.dirty = true; };
        const dispose = () => {
            if (sizes.get(key) !== sheet) return;
            base.off('update', invalidate);
            base.off('dispose', dispose);
            sizes.delete(key);
            if (!sizes.size) sheets.delete(base);
            for (const page of pages.values()) page.bitmap.baseTexture.destroy();
            pages.clear();
        };
        base.on('update', invalidate);
        base.on('dispose', dispose);
        // LINEAR filtering needs one adjacent texel on each internal edge.
        const sheet = {base, border, pages, dispose, users: 0,
            spanX: base.width <= limit ? limit : limit - 2 * border,
            spanY: base.height <= limit ? limit : limit - 2 * border};
        sizes.set(key, sheet);
        return sheet;
    }

    function pageAt(sheet, x, y) {
        const key = y * Math.ceil(sheet.base.width / sheet.spanX) + x;
        let page = sheet.pages.get(key);
        if (!page) {
            const left = Math.max(0, x * sheet.spanX - sheet.border);
            const top = Math.max(0, y * sheet.spanY - sheet.border);
            const right = Math.min(sheet.base.width, (x + 1) * sheet.spanX + sheet.border);
            const bottom = Math.min(sheet.base.height, (y + 1) * sheet.spanY + sheet.border);
            page = {bitmap: new Bitmap(right - left, bottom - top), left, top, dirty: true};
            sheet.pages.set(key, page);
        }
        if (page.dirty) {
            const bitmap = page.bitmap;
            bitmap.context.clearRect(0, 0, bitmap.width, bitmap.height);
            bitmap.context.drawImage(sheet.base.source, page.left, page.top, bitmap.width, bitmap.height,
                0, 0, bitmap.width, bitmap.height);
            bitmap.baseTexture.scaleMode = sheet.base.scaleMode;
            bitmap._setDirty();
            page.dirty = false;
        }
        return page;
    }

    // Each source sprite owns its draw objects: Pixi may keep them until a
    // batch flush. The underlying pixel pages are shared across all frames and actors.
    function drawRegion(parent, pool, sheet, renderer, x, y, width, height, left, top, scaleX, scaleY) {
        const endX = x + width;
        const endY = y + height;
        for (let sy = y; sy < endY;) {
            const row = Math.floor(sy / sheet.spanY);
            const h = Math.min(endY, (row + 1) * sheet.spanY) - sy;
            for (let sx = x; sx < endX;) {
                const col = Math.floor(sx / sheet.spanX);
                const w = Math.min(endX, (col + 1) * sheet.spanX) - sx;
                const i = pool.used++;
                const sprite = pool.sprites[i] || (pool.sprites[i] = new Sprite());
                sprite.parent = parent;
                const page = pageAt(sheet, col, row);
                sprite.bitmap = page.bitmap;
                sprite.setFrame(sx - page.left, sy - page.top, w, h);
                sprite.position.set(left + (sx - x) * scaleX, top + (sy - y) * scaleY);
                sprite.scale.set(scaleX, scaleY);
                sprite.tint = parent.tint;
                sprite.blendMode = parent.blendMode;
                sprite._isPicture = parent._isPicture || parent instanceof TilingSprite;
                if (sheet.border && sprite._isPicture) {
                    // pixi-picture clamps to the source frame to prevent atlas
                    // bleed. Keep that outer clamp and allow the internal border.
                    const frame = parent.texture.frame;
                    const sample = sprite._omoriSampleFrame || (sprite._omoriSampleFrame = {});
                    sample.x = Math.max(0, frame.x - page.left);
                    sample.y = Math.max(0, frame.y - page.top);
                    sample.width = Math.min(page.bitmap.width, frame.x + frame.width - page.left) - sample.x;
                    sample.height = Math.min(page.bitmap.height, frame.y + frame.height - page.top) - sample.y;
                }
                sprite.updateTransform();
                renderSprite.call(sprite, renderer);
                sx += w;
            }
            sy += h;
        }
    }

    function drawTiled(parent, pool, sheet, renderer) {
        const frame = parent.texture.frame;
        const scaleX = parent.tileScale.x;
        const scaleY = parent.tileScale.y;
        if (scaleX <= 0 || scaleY <= 0) return;
        const left = -parent.anchor.x * parent.width;
        const top = -parent.anchor.y * parent.height;
        // MV's origin is rounded to whole pixels by TilingSprite.updateTransform.
        // Only intersect the repeating texture with the visible viewport.
        const mod = (n, size) => (n % size + size) % size;
        const startX = mod(-parent.tilePosition.x / scaleX, frame.width);
        let sy = mod(-parent.tilePosition.y / scaleY, frame.height);
        for (let y = 0; y < parent.height;) {
            const h = Math.min(frame.height - sy, (parent.height - y) / scaleY);
            let sx = startX;
            for (let x = 0; x < parent.width;) {
                const w = Math.min(frame.width - sx, (parent.width - x) / scaleX);
                drawRegion(parent, pool, sheet, renderer, frame.x + sx, frame.y + sy,
                    w, h, left + x, top + y, scaleX, scaleY);
                x += w * scaleX;
                sx = 0;
            }
            y += h * scaleY;
            sy = 0;
        }
    }

    function subtreeRemoved() {
        // An earlier "removed" listener can already have destroyed the sprite.
        const users = subtreeUsers.get(this);
        if (users) for (const sprite of users) release(sprite);
    }

    function watchRemoval(sprite) {
        const ancestors = [];
        // MV detaches an animation or an entire spriteset without destroying
        // its children. Pixi emits "removed" on the subtree root only.
        for (let node = sprite; node; node = node.parent) {
            let users = subtreeUsers.get(node);
            if (!users) {
                users = new Set();
                subtreeUsers.set(node, users);
                node.on('removed', subtreeRemoved);
            }
            users.add(sprite);
            ancestors.push(node);
        }
        return ancestors;
    }

    function release(parent) {
        const pool = pieces.get(parent);
        if (!pool) return;
        pieces.delete(parent);
        for (const node of pool.ancestors) {
            const users = subtreeUsers.get(node);
            users.delete(parent);
            if (!users.size) {
                node.off('removed', subtreeRemoved);
                subtreeUsers.delete(node);
            }
        }
        for (const sprite of pool.sprites) {
            sprite.parent = null;
            sprite.destroy({texture: true}); // Other actors may still use the same baseTexture.
        }
        // MV can reserve the original bitmap across scenes. The extra canvas
        // and GPU pages are only needed while at least one sprite uses them.
        if (--pool.sheet.users === 0) pool.sheet.dispose();
    }

    function install(type, repeating) {
        const render = type.prototype._renderWebGL;
        const destroy = type.prototype.destroy;
        type.prototype._renderWebGL = function (renderer) {
            let limit = limits.get(renderer.gl);
            if (!limit) {
                limit = renderer.gl.getParameter(renderer.gl.MAX_TEXTURE_SIZE);
                if (!limit) return; // A lost context is restored by Pixi.
                limits.set(renderer.gl, limit);
            }
            const texture = this.texture;
            const base = texture.baseTexture;
            const frame = texture.frame;
            if ((base.width <= limit && base.height <= limit) || !frame.width || !frame.height) {
                if (pieces.has(this)) release(this);
                return render.call(this, renderer);
            }
            if (this.bitmap) {
                if (!this.bitmap.isReady()) return;
                this.bitmap.touch();
                this.bitmap.checkDirty();
            }
            const sheet = sheetFor(base, limit);
            let pool = pieces.get(this);
            if (!pool || pool.sheet !== sheet) {
                if (pool) release(this);
                pool = {sheet, sprites: [], ancestors: watchRemoval(this)};
                pieces.set(this, pool);
                sheet.users++;
            }
            pool.used = 0;
            if (repeating) return drawTiled(this, pool, sheet, renderer);
            const left = (texture.trim ? texture.trim.x : 0) - this.anchor.x * texture.orig.width;
            const top = (texture.trim ? texture.trim.y : 0) - this.anchor.y * texture.orig.height;
            drawRegion(this, pool, sheet, renderer, frame.x, frame.y, frame.width, frame.height,
                left, top, 1, 1);
        };
        type.prototype.destroy = function (options) {
            release(this);
            return destroy.call(this, options);
        };
    }

    install(Sprite, false);
    install(TilingSprite, true);
})();
