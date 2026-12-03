/* Draw full-resolution MV sprites and scrolling backgrounds on smaller mobile GPUs. */
(function () {
    'use strict';
    const limits = new WeakMap();
    const sheets = new WeakMap();
    const pieces = new WeakMap();
    const renderSprite = Sprite.prototype._renderWebGL;

    function sheetFor(base, limit) {
        let sheet = sheets.get(base);
        if (sheet && sheet.limit === limit) return sheet;
        if (sheet) sheet.dispose();
        const pages = new Map();
        const invalidate = () => { for (const page of pages.values()) page.dirty = true; };
        const dispose = () => {
            base.off('update', invalidate);
            base.off('dispose', dispose);
            sheets.delete(base);
            for (const page of pages.values()) page.bitmap.baseTexture.destroy();
        };
        base.on('update', invalidate);
        base.on('dispose', dispose);
        sheet = {base, limit, pages, dispose};
        sheets.set(base, sheet);
        return sheet;
    }

    function pageAt(sheet, x, y) {
        const key = y * Math.ceil(sheet.base.width / sheet.limit) + x;
        let page = sheet.pages.get(key);
        const left = x * sheet.limit;
        const top = y * sheet.limit;
        if (!page) {
            const width = Math.min(sheet.limit, sheet.base.width - left);
            const height = Math.min(sheet.limit, sheet.base.height - top);
            page = {bitmap: new Bitmap(width, height), dirty: true};
            sheet.pages.set(key, page);
        }
        if (page.dirty) {
            const bitmap = page.bitmap;
            bitmap.context.clearRect(0, 0, bitmap.width, bitmap.height);
            bitmap.context.drawImage(sheet.base.source, left, top, bitmap.width, bitmap.height,
                0, 0, bitmap.width, bitmap.height);
            bitmap.baseTexture.scaleMode = sheet.base.scaleMode;
            bitmap._setDirty();
            page.dirty = false;
        }
        return page.bitmap;
    }

    // Each source sprite owns its draw objects: Pixi may keep them until a
    // batch flush. The underlying pixel pages are shared across all frames and actors.
    function drawRegion(parent, pool, sheet, renderer, x, y, width, height, left, top, scaleX, scaleY) {
        const endX = x + width;
        const endY = y + height;
        for (let sy = y; sy < endY;) {
            const row = Math.floor(sy / sheet.limit);
            const h = Math.min(endY, (row + 1) * sheet.limit) - sy;
            for (let sx = x; sx < endX;) {
                const col = Math.floor(sx / sheet.limit);
                const w = Math.min(endX, (col + 1) * sheet.limit) - sx;
                const i = pool.used++;
                const sprite = pool.sprites[i] || (pool.sprites[i] = new Sprite());
                sprite.parent = parent;
                sprite.bitmap = pageAt(sheet, col, row);
                sprite.setFrame(sx - col * sheet.limit, sy - row * sheet.limit, w, h);
                sprite.position.set(left + (sx - x) * scaleX, top + (sy - y) * scaleY);
                sprite.scale.set(scaleX, scaleY);
                sprite.tint = parent.tint;
                sprite.blendMode = parent.blendMode;
                sprite._isPicture = parent._isPicture || parent instanceof TilingSprite;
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

    function release(parent) {
        const pool = pieces.get(parent);
        if (!pool) return;
        pieces.delete(parent);
        for (const sprite of pool.sprites) {
            sprite.parent = null;
            sprite.destroy({texture: true}); // Other actors may still use the same baseTexture.
        }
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
            let pool = pieces.get(this);
            if (!pool) { pool = {sprites: []}; pieces.set(this, pool); }
            pool.used = 0;
            const sheet = sheetFor(base, limit);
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
