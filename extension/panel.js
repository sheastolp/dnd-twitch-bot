// GuildScribe panel: "My Hero" (the viewer's own sheet, inventory, purse and
// party), "Adventure" (buttons for !adventure, its inventory and shop,
// !autohunt and !dndduel; hidden when the
// channel has all of them switched off),
// "Guild" (raid boss, fights under way, giveaway, leaderboards) and
// "Delve" (The Endless Delve as it stands on stream; hidden when the
// channel has it switched off).
(function () {
  "use strict";
  var R = GS.R;
  var tab = "hero";
  var last = null;
  var busy = false; // an action is on its way
  var armed = null; // a "sure?" button waiting for its second press
  var armTimer = null;
  var selected = 0; // the inventory item whose buttons are showing
  var target = ""; // what's typed in the duel box, kept across redraws
  var $ = function (id) { return document.getElementById(id); };

  function heroTab(s) {
    var v = s.viewer || {};
    if (!v.shared) return R.shareCta();
    if (!v.character) return R.noHero(v) + (v.party ? R.party(v.party) : "");
    return R.hero(v, s.play && s.play.adventure && v.play ? R.inventory(v.play.gear, ui(s)) : "");
  }

  /** What the button sections need to know. */
  function ui(s) {
    var staff = s.role === "broadcaster" || s.role === "moderator";
    return { closed: !s.channel.live && !staff, busy: busy, armed: armed, selected: selected, target: target };
  }

  function playTab(s) {
    var v = s.viewer || {};
    if (!v.shared) return R.shareCta();
    if (!v.character) return R.noHero(v);
    if (!v.play) return '<div class="cta muted">Looking for your hero…</div>';
    return R.play(s.play, v.play, ui(s));
  }

  function guildTab(s) {
    var you = s.viewer && s.viewer.name;
    var out = R.raid(s.raid) + R.fights(s.battle) + R.giveaway(s.giveaway) + R.recent(s.recent) + R.gold(s.gold, you) + R.guild(s.guild);
    return out || '<div class="cta muted">The guild hall is quiet. Type <code>!hunt</code> in chat to stir things up.</div>';
  }

  function selectTab(name) {
    tab = name;
    document.querySelectorAll(".tabs button").forEach(function (x) { x.setAttribute("aria-selected", String(x.dataset.tab === name)); });
  }

  function render() {
    var s = last;
    if (!s) return;
    $("head").innerHTML = R.header(s.connected ? s : null);
    if (!s.connected) { $("body").innerHTML = R.notConnected(); return; }
    var delveOn = !!s.delve;
    $("tab-delve").classList.toggle("hidden", !delveOn);
    $("tab-play").classList.toggle("hidden", !s.play);
    if ((tab === "delve" && !delveOn) || (tab === "play" && !s.play)) selectTab("hero");
    // The body is redrawn on every update: put focus and the caret back where they were.
    var at = document.activeElement;
    var focusId = at && $("body").contains(at) ? at.id : "";
    var caret = focusId === "duel-target" ? [at.selectionStart, at.selectionEnd] : null;
    var scroll = $("body").scrollTop;
    $("body").innerHTML = tab === "hero" ? heroTab(s) : tab === "play" ? playTab(s) : tab === "delve" ? R.delve(s.delve, s.viewer && s.viewer.name) : guildTab(s);
    $("body").scrollTop = scroll;
    var back = focusId && $(focusId);
    if (back) {
      back.focus({ preventScroll: true });
      if (caret) back.setSelectionRange(caret[0], caret[1]);
    }
  }

  function note(text, bad) {
    $("note").textContent = text || "";
    $("note").classList.toggle("hidden", !text);
    $("note").classList.toggle("bad", !!bad);
  }

  function disarm() { clearTimeout(armTimer); armed = null; }

  function act(btn) {
    if (busy) return;
    var name = btn.dataset.act;
    if (btn.hasAttribute("data-sure") && armed !== btn.id) {
      disarm();
      armed = btn.id;
      armTimer = setTimeout(function () { armed = null; render(); }, 4000);
      render();
      return;
    }
    disarm();
    var body = { action: name };
    if (btn.dataset.minutes) body.minutes = Number(btn.dataset.minutes);
    if (btn.dataset.item) body.item = name === "shop-buy" ? btn.dataset.item : Number(btn.dataset.item);
    if (name === "duel-challenge") {
      body.target = target.trim();
      body.classic = btn.dataset.classic === "1";
      if (!body.target) { note("Type the Twitch name of who you want to duel.", true); $("duel-target").focus(); return; }
    }
    busy = true;
    note("Sending word to the guild…");
    render();
    GS.act(body, function (r) {
      busy = false;
      if (r.ok && name === "duel-challenge") target = "";
      note(r.ok ? r.replies.join("\n") : r.error, !r.ok);
      render();
    });
  }

  document.querySelector(".tabs").addEventListener("click", function (e) {
    var b = e.target.closest("button[data-tab]");
    if (!b) return;
    selectTab(b.dataset.tab);
    if (!busy) note("");
    disarm();
    $("body").scrollTop = 0;
    render();
  });
  $("body").addEventListener("click", function (e) {
    var pick = e.target.closest("button[data-select]");
    if (pick) {
      var key = Number(pick.dataset.select);
      selected = selected === key ? 0 : key;
      disarm();
      render();
      return;
    }
    if (e.target.closest("[data-action=share]")) GS.requestShare();
    var b = e.target.closest("button[data-act]");
    if (b) act(b);
  });
  $("body").addEventListener("input", function (e) {
    if (e.target.id === "duel-target") target = e.target.value;
  });
  $("body").addEventListener("keydown", function (e) {
    if (e.key === "Enter" && e.target.id === "duel-target") { e.preventDefault(); act($("duel-quick")); }
  });

  $("head").innerHTML = R.header(null);
  GS.onState(function (s, err) {
    $("err").textContent = err || "";
    $("err").classList.toggle("hidden", !err);
    if (s) { last = s; render(); }
  });
  GS.start();
})();
