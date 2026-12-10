/**
 * RTS order mask v2 – start: link data, login, reasons, status lock, sending.
 * Uses the modules of the first mask (../config.js, ../utils.js, ../auth.js, ../orders.js) so both masks
 * share the endpoints per environment (?env=), the link decoding and the login.
 */
(function () {
    'use strict';
    const $ = s => document.querySelector(s);
    // Two link forms: old links carry all order data (#data= / ?data=); short links (F10 from 10.12.2026) carry only
    // the WP numbers (#ids=…&s=…&cw=…&dl=…) and load the rest from "Transportstatus lesen" after login.
    // F10 adds #data= as well while the link stays short, so a mask without the status flow still works.
    const linkOrders = Utils.getOrdersFromUrl();
    const short = RtsV2Map.shortLink(window.location.hash);
    let orders = RtsV2Map.fromLink(linkOrders);
    const statusUrl = () => typeof ENDPOINTS !== 'undefined' && ENDPOINTS.statusRead;
    let notified = false;
    function notifyOpened(list) {
        if (notified || !list.length) return;
        notified = true;
        // same call as the first mask: tell RTS that the link was opened
        OrderModule.notifyLinkOpened(list).catch(() => {});
    }
    notifyOpened(linkOrders);

    function fallbackReasons() {
        return APP_CONFIG.reasons.filter(r => r.value !== 'None').map(r => r.text);
    }

    async function loadReasons() {
        const live = await OrderModule.fetchDunningReasons();
        const list = (live || []).map(r => String(r.text || '').trim()).filter(t => /^\d\d/.test(t));
        return list.length ? list : fallbackReasons();
    }

    /** Current status per transport. Not configured or not reachable -> no lock (as in the first mask). */
    async function loadStatus(ids) {
        const url = statusUrl();
        if (!url || !ids.length) return { available: false, transports: [] };
        try {
            const r = await fetch(url, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mask: 'order', orderIds: ids.slice(0, 200), sessionToken: AuthModule.getSessionToken() || '' })
            });
            if (!r.ok) return { available: false, transports: [] };
            const body = await r.json();
            return { available: true, transports: Array.isArray(body.transports) ? body.transports : [] };
        } catch (e) {
            console.warn('Status could not be read', e);
            return { available: false, transports: [] };
        }
    }

    /** Sends transports to the write-back flow. Resolves {success, message}. */
    async function submit(list) {
        const sessionToken = AuthModule.getSessionToken();
        if (!sessionToken) return { success: false, message: 'Sitzung abgelaufen. Bitte die Seite neu laden und erneut anmelden.' };
        // The write-back flow answers before it works and silently ignores transports that are no longer in 11
        // (deadline passed -> 12.1, or already answered). So read the live status first and send only open ones.
        let closed = 0;
        const check = await loadStatus(list.map(o => o.id));
        if (check.available) {
            closed = RtsV2Map.applyStatus(list, check.transports);
            list = list.filter(o => !o.lockedOnOpen);
            if (!list.length) return { success: true, message: '', closed };
        }
        try {
            const r = await fetch(APP_CONFIG.api.orderSubmitUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Session-Token': sessionToken },
                body: JSON.stringify({ submissionTimestamp: new Date().toISOString(), sessionToken, orders: list.map(RtsV2Map.toSubmit) })
            });
            if (r.ok) return { success: true, message: '', closed };
            return { success: false, message: `Senden fehlgeschlagen (Status ${r.status}). Es wurde nichts gespeichert – bitte erneut versuchen.` };
        } catch (e) {
            console.error('Submit error', e);
            return { success: false, message: 'Senden fehlgeschlagen. Bitte die Verbindung prüfen und erneut versuchen.' };
        }
    }

    async function start() {
        $('#loginScreen').hidden = true;
        $('#loading').hidden = false;
        const ids = short.ids.length ? short.ids : orders.map(o => o.id);
        const [reasons, status] = await Promise.all([loadReasons(), loadStatus(ids)]);
        if (short.ids.length && status.available) {
            // short link: RTS is the source of the order data (live, not frozen at send time)
            const live = RtsV2Map.fromLink(RtsV2Map.linkFromStatus(status.transports).map(o => Utils.normalizeOrder(o)));
            if (live.length) orders = live;
            notifyOpened(orders.map(o => ({ orderId: o.id, supplier: o.supplier })));
        }
        const locked = RtsV2Map.applyStatus(orders, status.transports);
        $('#loading').hidden = true;
        document.body.classList.remove('gate');
        if (!orders.length) {
            if (short.ids.length) $('#noDataText').textContent = status.available
                ? 'Die Transporte aus diesem Link wurden in RTS nicht gefunden. Bitte die BMW Logistik informieren.'
                : 'Die Transporte konnten gerade nicht geladen werden. Bitte die Seite in einigen Minuten neu laden oder die BMW Logistik informieren.';
            $('#noData').hidden = false; return;
        }
        startMask({ orders, reasons, locked, statusAvailable: status.available, submit,
                    supplier: orders[0].supplier || short.supplier, cw: orders[0].cw || short.cw, deadline: short.deadline });
    }

    $('#loginForm').addEventListener('submit', async ev => {
        ev.preventDefault();
        const btn = $('#loginBtn'), msg = $('#loginMsg');
        btn.disabled = true; btn.textContent = 'Überprüfung …'; msg.textContent = '';
        const res = await AuthModule.authenticate($('#username').value.trim(), $('#password').value);
        if (res.success) { start(); return; }
        msg.textContent = res.message;
        btn.disabled = false; btn.textContent = 'Anmelden';
    });
})();
