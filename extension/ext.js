// GuildScribe Twitch Extension — shared code for the panel, video overlay and
// config views: talks to the Twitch helper, polls the bot's /ext/state with the
// extension JWT, sends the panel's button presses to /ext/action, and renders the parchment sections each view stacks up.
//
// Open any view with ?demo=1 (or ?demo=noshare / ?demo=nohero / ?demo=off /
// ?demo=nodelve / ?demo=idle / ?demo=duel / ?demo=offline) outside Twitch to see it with sample data.
(function () {
  "use strict";

  /** The GuildScribe server (EBS). Must also be on the extension's
   *  "Allowlist for URL Fetching Domains" in the Twitch Developer Console. */
  var EBS = "https://guildscribe.tavernworks.dev";
  var POLL_MS = 20000;

  var params = new URLSearchParams(location.search);
  var demo = params.get("demo");
  var twitch = window.Twitch && window.Twitch.ext;
  // Opened straight in a browser (not framed by Twitch): show sample data.
  if (!demo && (!twitch || window.top === window)) demo = "1";

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function pct(a, b) { return b > 0 ? Math.max(0, Math.min(100, (a / b) * 100)) : 0; }
  function cap(s) { s = String(s || ""); return s.charAt(0).toUpperCase() + s.slice(1); }
  function sign(n) { return (n >= 0 ? "+" : "") + n; }
  function bar(cur, max, cls, label) {
    return '<div class="bar ' + (cls || "") + '"><i style="width:' + pct(cur, max).toFixed(1) + '%"></i><span>' +
      esc(label != null ? label : cur + " / " + max) + "</span></div>";
  }
  function sec(title, body, aside) {
    return '<section class="sec"><h2>' + esc(title) + (aside ? '<span class="aside">' + esc(aside) + "</span>" : "") + "</h2>" + body + "</section>";
  }

  var D20 =
    '<svg class="d20" viewBox="0 0 32 32" aria-hidden="true"><polygon points="16,1 30,9 30,23 16,31 2,23 2,9" fill="#8f4210" stroke="#f3dc8e" stroke-width="1.4"/>' +
    '<polygon points="16,7 25,22 7,22" fill="none" stroke="#f3dc8e" stroke-width="1"/><path d="M16 1 16 7M30 9 25 22M2 9 7 22M16 31 7 22M16 31 25 22M2 23 7 22M30 23 25 22M30 9 16 7M2 9 16 7" stroke="#f3dc8e" stroke-width=".7" opacity=".8"/>' +
    '<text x="16" y="19.5" text-anchor="middle" font-size="7" font-weight="700" fill="#fbe9c8" font-family="Georgia,serif">20</text></svg>';

  // ── Section renderers ─────────────────────────────────────────────

  var R = {};

  R.header = function (s) {
    var ch = s && s.channel;
    return '<header class="head">' + D20 + '<div class="grow"><h1>GuildScribe</h1><div class="chan">' +
      (ch ? '<span class="live' + (ch.live ? " on" : "") + '"></span>' + esc(ch.name) + (ch.live ? " · live" : " · offline") : "Guild hall in Twitch chat") +
      "</div></div></header>";
  };

  R.shareCta = function () {
    return '<div class="cta"><p><b>See your own hero here.</b></p>' +
      '<p class="muted small">GuildScribe needs your Twitch name to find your character, gold and party in this channel.</p>' +
      '<button class="btn" data-action="share">Share my Twitch name</button>' +
      '<p class="muted small">New here? Type <code>!createchar</code> in chat.</p></div>';
  };

  R.noHero = function (v) {
    return '<div class="cta"><p><b>' + esc(v.name || "Adventurer") + ", you have no hero yet.</b></p>" +
      '<p>Type <code>!createchar</code> in chat to join the guild.</p>' +
      '<p class="muted small">Then hunt with <code>!hunt</code>, join a party with <code>!party</code>, and check your sheet with <code>!char</code>.</p></div>';
  };

  /** inventory: the adventure gear section, when the panel wants it here. */
  R.hero = function (v, inventory) {
    var c = v.character;
    var xpLabel = c.xpNext ? c.xp + " / " + c.xpNext + " XP" : c.xp + " XP · max level";
    var scores = ["STR", "DEX", "CON", "INT", "WIS", "CHA"].map(function (k) {
      var s = c.scores[k] || { score: 10, mod: 0 };
      return '<div class="score"><div class="k">' + k + '</div><div class="m">' + sign(s.mod) + '</div><div class="v">' + s.score + "</div></div>";
    }).join("");
    var body = '<p class="hero-name">' + esc(v.name) + "</p>" +
      '<div class="hero-sub">Level ' + c.level + " " + esc(c.race) + " " + esc(cap(c.cls)) + "</div>" +
      bar(c.hp, c.hpMax, "", "HP " + c.hp + " / " + c.hpMax) +
      bar(c.xp - c.xpFloor, (c.xpNext || c.xp) - c.xpFloor || 1, "xp", xpLabel) +
      '<div class="chips"><span class="chip">AC <b>' + c.ac + '</b></span><span class="chip">Speed <b>' + c.speed + " ft</b></span>" +
      (v.gold ? '<span class="chip">Purse <b>' + esc(v.gold.text) + "</b>" + (v.gold.rank ? " · #" + v.gold.rank : "") + "</span>" : "") +
      "</div>" + '<div class="scores">' + scores + "</div>";
    var out = '<section class="sec">' + body + "</section>";
    out += inventory || "";
    if (v.party) out += R.party(v.party);
    var gear = (c.items || []).concat(c.spells || []);
    if (gear.length) {
      out += sec("Pack & spells", '<div class="chips">' + gear.map(function (g) { return '<span class="chip">' + esc(g) + "</span>"; }).join("") + "</div>");
    }
    return out;
  };

  R.party = function (p) {
    var rows = p.members.map(function (m) {
      return '<div class="member"><div><span class="' + (m.you ? "you" : "") + '">' + esc(m.name) + '</span><div class="meta">' +
        (m.level ? "Lv " + m.level + " " + esc(cap(m.cls)) : "no hero") + "</div></div>" +
        (m.hpMax ? bar(m.hp, m.hpMax, "", m.hp + "/" + m.hpMax) : "") + "</div>";
    }).join("");
    return sec("Party · " + p.name, rows, p.members.length + " strong");
  };

  R.raid = function (r) {
    if (!r) return "";
    var top = (r.contributors || []).slice(0, 3).map(function (c, i) {
      return '<li><span class="n">' + (i + 1) + '</span><span class="who">' + esc(c.name) + '</span><span class="val">' + c.damage + " dmg</span></li>";
    }).join("");
    return sec("Raid boss", '<b>' + esc(r.monster) + '</b> <span class="muted small">CR ' + esc(r.cr) + " · AC " + r.ac + "</span>" +
      bar(r.slain ? 0 : r.hp, r.hpMax, "", r.slain ? "Slain!" : r.hp + " / " + r.hpMax) +
      '<div class="small muted">' + esc(r.state) + "</div>" + (top ? '<ul class="rows">' + top + "</ul>" : ""), r.raids ? r.raids + " raids" : "");
  };

  R.fights = function (fights) {
    if (!fights || !fights.length) return "";
    return fights.map(function (f) {
      var sides = f.sides.map(function (side) {
        return '<div class="fight-side"><div class="lbl">' + esc(side.label) + "</div>" + side.combatants.map(function (c) {
          return '<div class="combatant' + (c.down ? " down" : "") + '"><span class="' + (c.turn ? "turn" : "") + '">' + esc(c.name) + "</span>" +
            bar(c.hp, c.hpMax, "", c.hp + "/" + c.hpMax) + "</div>";
        }).join("") + "</div>";
      }).join("");
      return sec(f.title, sides, f.kind);
    }).join("");
  };

  R.recent = function (list) {
    if (!list || !list.length) return "";
    return sec("Recent battles", '<ul class="rows">' + list.map(function (b) {
      var win = b.outcome === "win";
      return '<li><span class="who">' + esc(b.side) + ' <span class="muted">vs</span> ' + esc(b.foe) + '</span><span class="' + (win ? "outcome-win" : "outcome-loss") + '">' +
        esc(b.outcome === "win" ? "won" : b.outcome === "loss" ? "lost" : b.outcome) + "</span></li>";
    }).join("") + "</ul>");
  };

  R.giveaway = function (g) {
    if (!g) return "";
    if (!g.open && g.winners && g.winners.length) return sec("Giveaway", "<b>" + esc(g.prize) + "</b><div>Won by " + g.winners.map(esc).join(", ") + "</div>");
    if (!g.open) return "";
    return sec("Giveaway open", "<b>" + esc(g.prize) + '</b><div class="small muted">' + esc(g.cost) + " a ticket · " + g.entrants + " entrants · " +
      g.tickets + " tickets</div><div class=\"small\">Type <code>!giveaway enter</code> in chat.</div>");
  };

  R.gold = function (list, you) {
    if (!list || !list.length) return "";
    return sec("Richest adventurers", '<ul class="rows">' + list.map(function (r, i) {
      return '<li><span class="n">' + (i + 1) + '</span><span class="who' + (you && r.name.toLowerCase() === you.toLowerCase() ? " you" : "") + '">' +
        esc(r.name) + '</span><span class="val">' + esc(r.text) + "</span></li>";
    }).join("") + "</ul>");
  };

  R.guild = function (g) {
    if (!g) return "";
    var top = (g.top || []).map(function (h, i) {
      return '<li><span class="n">' + (i + 1) + '</span><span class="who">' + esc(h.name) + ' <span class="muted small">' + esc(h.race) + " " + esc(cap(h.cls)) +
        '</span></span><span class="val">Lv ' + h.level + "</span></li>";
    }).join("");
    return sec("Guild roll", top ? '<ul class="rows">' + top + "</ul>" : '<div class="empty">No heroes yet.</div>', g.characters + " heroes · " + g.parties + " parties");
  };

  // Big numbers as the Delve shows them on stream: 1.25K, 3.4M, …
  var SUF = ["", "K", "M", "B", "T", "Qa", "Qi", "Sx", "Sp", "Oc", "No", "Dc"];
  function fmt(n) {
    n = Number(n) || 0;
    if (n < 1000) return String(Math.floor(n));
    var e = Math.floor(Math.log10(n) / 3);
    if (e >= SUF.length) return n.toExponential(2).replace("+", "");
    var v = n / Math.pow(1000, e);
    return (v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : Math.floor(v)) + SUF[e];
  }
  var UPGRADES = [["sword", "Sellswords"], ["banner", "War banner"], ["whet", "Whetstones"], ["map", "Treasure maps"]];

  R.delveHow = function (d) {
    return sec("How to play", '<div class="small">Say anything in chat to join the party for 10 minutes — every message lands a strike. ' +
      "<code>" + esc(d.words.big) + "</code> anywhere in a message is a big hit; <code>" + esc(d.words.buff) + "</code> doubles everyone's damage for 20 s. " +
      'A saved hero (<code>!createchar</code>) hits harder.</div>');
  };

  /** The Endless Delve: compact (the video overlay's Live tab) or the full panel tab. */
  R.delve = function (d, you, compact) {
    if (!d) return "";
    if (!d.running) {
      return compact ? "" : '<div class="cta"><p><b>The Endless Delve isn\'t on screen right now.</b></p>' +
        '<p class="muted small">It plays in the stream\'s be-right-back and just-chatting scenes. Check back when it\'s up.</p></div>' + R.delveHow(d);
    }
    var me = String(you || "").toLowerCase();
    var progress = d.boss ? "Boss! " + Math.ceil(d.bossLeft) + " s left" : d.farm ? "Regrouping before another try" : "Kills " + d.kills + " / " + d.killsPerFloor;
    var chips = '<span class="chip">Gold <b>' + fmt(d.gold) + '</b></span><span class="chip">Party <b>' + fmt(d.dps) + "</b> dmg/s</span>" +
      (d.renown ? '<span class="chip">Renown <b>×' + (1 + 0.2 * d.renown).toFixed(1) + "</b></span>" : "") +
      (d.blessLeft > 0 ? '<span class="chip blessed">Blessed <b>×2</b></span>' : "");
    var out = sec("The Endless Delve",
      '<div class="delve-mon' + (d.boss ? " boss" : "") + '"><span class="icon">' + esc(d.monster.icon) + '</span><div class="grow"><b>' + esc(d.monster.name) + "</b>" +
      bar(d.hp, d.hpMax, "", fmt(Math.ceil(d.hp)) + " / " + fmt(d.hpMax)) + '<div class="small muted">' + esc(progress) + "</div></div></div>" +
      '<div class="chips">' + chips + "</div>",
      "Floor " + d.floor + " · record " + d.best);
    var party = d.party.map(function (p) {
      return '<span class="chip' + (p.name.toLowerCase() === me ? " you" : "") + '">' + esc(p.name) + (p.level ? " <b>L" + p.level + "</b>" : "") + "</span>";
    }).join("") + (d.partySize > d.party.length ? '<span class="chip">+' + (d.partySize - d.party.length) + " more</span>" : "");
    out += sec("The party", d.partySize ? '<div class="chips">' + party + "</div>" : '<div class="empty">The party marches alone. Say anything in chat to join!</div>',
      d.partySize ? d.partySize + " delving · +" + d.partySize * 20 + "% damage" : "");
    if (compact) return out;
    if (d.mvp.length) {
      out += sec("Top delvers", '<ul class="rows">' + d.mvp.map(function (m, i) {
        return '<li><span class="n">' + (i + 1) + '</span><span class="who' + (m.name.toLowerCase() === me ? " you" : "") + '">' + esc(m.name) +
          '</span><span class="val">' + fmt(m.damage) + " dmg</span></li>";
      }).join("") + "</ul>");
    }
    out += sec("Quartermaster", '<div class="chips">' + UPGRADES.map(function (u) {
      return '<span class="chip">' + u[1] + " <b>Lv " + (d.upgrades[u[0]] || 0) + "</b></span>";
    }).join("") + "</div>", d.runs ? d.runs + (d.runs === 1 ? " retreat" : " retreats") + " to the tavern" : "");
    return out + R.delveHow(d);
  };

  // ── The Adventure tab ──

  /** "3 min", "1 h 5 min"; "any moment" once it's due (the bot looks every minute or so). */
  function wait(ms) {
    if (!(ms > 0)) return "any moment";
    var m = Math.ceil(ms / 60000);
    return m < 60 ? m + " min" : Math.floor(m / 60) + " h" + (m % 60 ? " " + (m % 60) + " min" : "");
  }
  function within(ms) { return ms > 0 ? "in " + wait(ms) : "any moment"; }

  /** An action button. o: id (its own when several share an action), cls, sure (asks for a second press), data (extra attributes), off, pressed. */
  function actBtn(ui, act, label, o) {
    o = o || {};
    var id = o.id || act;
    var asking = o.sure && ui.armed === id;
    return '<button type="button" class="btn ' + (o.cls || "") + (asking ? " asking" : "") + '" id="' + id + '" data-act="' + act + '"' + (o.sure ? " data-sure" : "") + (o.data || "") +
      (o.pressed != null ? ' aria-pressed="' + o.pressed + '"' : "") + (ui.busy || ui.closed || o.off ? " disabled" : "") + ">" +
      (asking ? "Sure? Press again" : label) + "</button>";
  }
  function acts(html) { return '<div class="acts">' + html + "</div>"; }
  function chip(label, value) { return '<span class="chip">' + label + " <b>" + esc(value) + "</b></span>"; }
  function plural(n, w) { return n + " " + w + (n === 1 ? "" : "s"); }

  var OUTCOMES = { won: "completed", fled: "fled", fallen: "out of hearts", stopped: "headed home" };

  R.adventure = function (a, ui) {
    var r = a.running;
    if (!r) {
      var l = a.last;
      var out = l ? '<div class="small muted">Last time: “' + esc(l.quest) + "”, " + (OUTCOMES[l.outcome] || "ended") + " after " + plural(l.chapter, "chapter") + ", +" + l.xp + " XP" +
        (l.gold ? " and " + esc(l.gold) : "") + ".</div>" : '<div class="small">A short quest your hero plays in ' + a.chapters + " chapters, about " + wait(a.chapterMs) + " each.</div>";
      if (a.restMs > 0) out += '<div class="small">Your hero is resting. Ready again ' + within(a.restMs) + ".</div>";
      return sec("Adventure", out + acts(actBtn(ui, "adventure-start", "Set out", { cls: "wide", off: a.restMs > 0 })));
    }
    var hearts = "❤️".repeat(r.hearts) + "🖤".repeat(Math.max(0, r.maxHearts - r.hearts));
    var body = '<div class="quest"><span class="hearts" role="img" aria-label="' + r.hearts + " of " + r.maxHearts + ' hearts left">' + hearts + "</span> <b>" + esc(r.quest) + "</b></div>" +
      '<div class="chips">' + chip("Passed", r.passed) + chip("XP", "+" + r.xp) + (r.gold ? chip("Coin", r.gold) : "") + "</div>" +
      (r.party.length ? '<div class="small muted">' + (r.leader ? "With " + esc(r.leader) + "'s party: " : "Party: ") + r.party.map(esc).join(", ") + "</div>" : "") +
      '<div class="scene"><b>' + esc(r.scene) + '.</b> ' + esc(r.setup) + "</div>";
    body += r.options.map(function (o, i) {
      var n = i + 1;
      return actBtn(ui, "adventure-" + n, "<span>" + esc(cap(o.by ? o.by + " " + o.label : o.label)) + '</span><span class="check">' + esc(o.check) + "</span>", { cls: "choice", pressed: r.pick === n });
    }).join("");
    body += '<div class="small muted">Resolves ' + within(r.nextInMs) + ". " + (r.pick ? "You can switch until then." : "No pick? Your hero does what they're best at.") + "</div>";
    body += acts(
      (r.leader ? "" : actBtn(ui, r.hunt ? "adventure-hunt-off" : "adventure-hunt-on", "Road monsters: " + (r.hunt ? "on" : "off"), { id: "adventure-hunt", cls: "plain" })) +
      actBtn(ui, "adventure-stop", r.leader ? "Leave party" : "Head home", { cls: "plain", sure: true }));
    return sec("Adventure", body, "Chapter " + r.chapter + " of " + a.chapters);
  };

  var SLOTS = { weapon: "⚔️", armor: "🛡️", trinket: "💍" };
  function itemLine(i) {
    return '<span class="slot" role="img" aria-label="' + esc(i.slot) + '">' + (SLOTS[i.slot] || "") + '</span><span class="who"><b class="r-' + esc(i.rarity) + '">' + esc(i.name) +
      '</b> <span class="small muted">' + esc(i.bonus) + "</span></span>";
  }

  /** The hero's adventure gear: press an item to select it, then wear, take off, sell or drop it. */
  R.inventory = function (g, ui) {
    if (!g.items.length) return sec("Inventory", '<div class="empty">Nothing yet. Adventures turn up gear, and the shop sells it.</div>', "0 / " + g.size);
    var rows = g.items.map(function (i) {
      var on = ui.selected === i.key;
      var data = ' data-item="' + i.key + '"';
      return '<div class="item' + (on ? " on" : "") + '"><button type="button" class="itembtn" id="item-' + i.key + '" data-select="' + i.key + '" aria-expanded="' + on + '">' +
        itemLine(i) + (i.worn ? '<span class="worn">worn</span>' : "") + "</button>" +
        (on ? acts(
          (i.worn ? actBtn(ui, "gear-remove", "Take off", { data: data }) : actBtn(ui, "gear-wear", "Wear", { data: data })) +
          (i.sell ? actBtn(ui, "gear-sell", "Sell · " + esc(i.sell), { cls: "plain", sure: true, data: data }) : "") +
          actBtn(ui, "gear-drop", "Drop", { cls: "plain", sure: true, data: data })) : "") + "</div>";
    }).join("");
    return sec("Inventory", (ui.selected ? "" : '<div class="small muted">Press an item to wear it, take it off, sell or drop it.</div>') + rows +
      (g.chosen ? acts(actBtn(ui, "gear-best", "Wear my best gear", { cls: "plain" })) : ""), g.items.length + " / " + g.size);
  };

  R.shop = function (s, ui) {
    if (!s.open) return sec("Shop", '<div class="empty">Closed: coin is off in this channel.</div>');
    return sec("Shop", s.items.map(function (i) {
      return '<div class="item ware">' + itemLine(i) + actBtn(ui, "shop-buy", esc(i.price), { id: "buy-" + i.id, cls: "buy", off: !i.afford || s.full, data: ' data-item="' + esc(i.id) + '" aria-label="Buy ' + esc(i.name) + " for " + esc(i.price) + '"' }) + "</div>";
    }).join("") + '<div class="small muted">' + (s.full ? "Your pack is full. Sell or drop something first. " : "") + "New wares " + within(s.restockInMs) + ".</div>", "Purse " + s.purse);
  };

  var TRIPS = [[15, "15 min"], [30, "30 min"], [60, "1 h"], [120, "2 h"]];

  R.autohunt = function (h, waitMs, ui) {
    if (h) {
      return sec("Autohunt", '<div class="chips">' + chip("Won", h.wins) + chip("Lost", h.losses) + chip("XP", "+" + h.xp) + (h.gold ? chip("Coin", h.gold) : "") + "</div>" +
        '<div class="small muted">' + (h.endsInMs > 0 ? "Next monster " + within(h.nextInMs) + "." : "The trip is over; your hero is on the way back.") + "</div>" +
        acts(actBtn(ui, "autohunt-stop", "Call back", { cls: "plain", sure: true })), h.endsInMs > 0 ? wait(h.endsInMs) + " left" : "");
    }
    return sec("Autohunt", '<div class="small">Your hero hunts on their own and brings back XP and loot. For how long?</div>' +
      acts(TRIPS.map(function (t) {
        return actBtn(ui, "autohunt-start", t[1], { id: "autohunt-" + t[0], data: ' data-minutes="' + t[0] + '"', off: waitMs > 0 });
      }).join("")) + (waitMs > 0 ? '<div class="small muted">Your hero can hunt again ' + within(waitMs) + ".</div>" : ""));
  };

  R.duel = function (f, d, waitMs, ui) {
    var out = "";
    if (d.active) {
      var a = d.active;
      out += '<div><b>You ' + a.hp + " HP</b> · " + esc(a.foe) + " " + a.foeHp + ' HP</div><div class="small muted">' + (a.yourTurn ? "Your turn." : "Waiting for " + esc(a.foe) + ".") + "</div>" +
        acts(actBtn(ui, "duel-attack", "Attack", { off: !a.yourTurn }) + actBtn(ui, "duel-end", "End duel", { cls: "plain", sure: true }));
    }
    if (d.incoming) {
      out += '<div><b>' + esc(d.incoming.from) + "</b> challenges you to a " + (d.incoming.classic ? "turn-based" : "quick") + " duel!</div>" +
        acts(actBtn(ui, "duel-accept", "Accept") + actBtn(ui, "duel-decline", "Decline", { cls: "plain" }));
    }
    if (f.hunts) {
      out += acts(actBtn(ui, "duel-monster", "Fight a monster", { cls: "wide", off: waitMs > 0 })) +
        (waitMs > 0 ? '<div class="small muted">Ready for another monster ' + within(waitMs) + ".</div>" : "");
    }
    if (f.duels && !d.active) {
      out += '<label class="small" for="duel-target">Or challenge a viewer</label>' +
        '<input id="duel-target" type="text" maxlength="26" placeholder="Twitch name" autocomplete="off" autocapitalize="off" spellcheck="false" value="' + esc(ui.target) + '"' + (ui.closed ? " disabled" : "") + ">" +
        acts(actBtn(ui, "duel-challenge", "Quick duel", { id: "duel-quick" }) + actBtn(ui, "duel-challenge", "Turn by turn", { id: "duel-classic", data: ' data-classic="1"' })) +
        (d.outgoing ? '<div class="small muted">Waiting for ' + esc(d.outgoing.to) + " to accept.</div>" : "");
    }
    return out ? sec("Duel", out) : "";
  };

  /** f: which features the channel has on; p: what the viewer's hero is doing; ui: closed, busy, armed, selected, target. */
  R.play = function (f, p, ui) {
    return (ui.closed ? '<div class="sec small"><b>The stream is offline.</b> These buttons work again when it\'s live.</div>' : "") +
      (f.adventure ? R.adventure(p.adventure, ui) + R.inventory(p.gear, ui) + R.shop(p.gear.shop, ui) : "") +
      (f.autohunt ? R.autohunt(p.autohunt, p.huntWaitMs, ui) : "") +
      R.duel(f, p.duel, p.huntWaitMs, ui);
  };

  R.notConnected = function () {
    return '<div class="cta"><p><b>GuildScribe isn\'t connected to this channel yet.</b></p>' +
      '<p class="muted small">The streamer can raise the guild banner at <b>guildscribe.tavernworks.dev</b>.</p></div>';
  };

  // ── Data: Twitch helper + polling ─────────────────────────────────

  var listeners = [];
  var state = null;
  var auth = null;
  var timer = null;
  var visible = true;
  var acted = 0; // counts button presses, so a poll sent before one can't undo what it showed

  function emit(err) { listeners.forEach(function (fn) { fn(state, err || null); }); }

  function poll() {
    clearTimeout(timer);
    if (!auth || !visible) return;
    var before = acted;
    fetch(EBS + "/ext/state", { headers: { Authorization: "Bearer " + auth.token } })
      .then(function (r) { return r.json().catch(function () { return { ok: false, error: "Bad reply (" + r.status + ")." }; }); })
      .then(function (s) {
        if (before !== acted) return;
        if (s.ok) { state = s; emit(); } else emit(s.error || "GuildScribe is unreachable.");
      })
      .catch(function () { emit("GuildScribe is unreachable right now."); })
      .finally(function () { timer = setTimeout(poll, POLL_MS + Math.random() * 5000); });
  }

  /** Sends a button press; done({ ok, replies } or { ok: false, error }). */
  function act(body, done) {
    if (demo) { setTimeout(function () { done({ ok: true, replies: ["(Sample) In a stream, this is where the guild answers."] }); }, 400); return; }
    if (!auth) { done({ ok: false, error: "Still connecting to Twitch. Try again in a moment." }); return; }
    acted++;
    fetch(EBS + "/ext/action", {
      method: "POST",
      headers: { Authorization: "Bearer " + auth.token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
      .then(function (r) { return r.json().catch(function () { return { ok: false, error: "Bad reply (" + r.status + ")." }; }); })
      .catch(function () { return { ok: false, error: "GuildScribe is unreachable right now." }; })
      .then(function (r) {
        acted++;
        if (r.viewer && state) state = Object.assign({}, state, { viewer: r.viewer });
        done(r);
        emit();
      });
  }

  var GS = {
    esc: esc,
    cap: cap,
    fmt: fmt,
    R: R,
    demo: demo,
    /** Calls fn(state, error) on every update. */
    onState: function (fn) { listeners.push(fn); if (state) fn(state, null); },
    /** Asks Twitch to share the viewer's identity (the "Share" button). */
    requestShare: function () {
      if (twitch && twitch.actions) twitch.actions.requestIdShare();
      else if (demo) { state = demoState("1"); emit(); }
    },
    refresh: poll,
    act: act,
    start: function () {
      if (demo) { state = demoState(demo); setTimeout(emit, 0); return; }
      twitch.onAuthorized(function (a) {
        var first = !auth;
        // A changed user id means the viewer just shared (or revoked) their identity.
        var changed = auth && auth.userId !== a.userId;
        auth = a;
        if (first || changed) poll();
      });
      if (twitch.onVisibilityChanged) {
        twitch.onVisibilityChanged(function (isVisible) {
          visible = isVisible;
          if (visible) poll(); else clearTimeout(timer);
        });
      }
    },
    twitch: twitch,
  };

  // ── Demo data (outside Twitch, ?demo=…) ──────────────────────────

  function demoState(kind) {
    if (kind === "off") return { ok: true, connected: false };
    if (kind === "nodelve") { var s = demoState("1"); s.delve = { running: false, words: s.delve.words }; return s; }
    if (kind === "offline") { var o = demoState("1"); o.channel.live = false; return o; }
    if (kind === "idle" || kind === "duel") {
      var i = demoState("1");
      i.viewer.play = {
        gear: { size: 8, items: [], chosen: false, shop: i.viewer.play.gear.shop },
        adventure: { chapters: 5, chapterMs: 180000, running: null, restMs: kind === "idle" ? 0 : 240000, last: { quest: "The Drowned Bell", outcome: "won", chapter: 5, xp: 240, gold: "1 gp 2 sp" } },
        autohunt: null, huntWaitMs: kind === "idle" ? 0 : 90000,
        duel: kind === "idle" ? { incoming: null, outgoing: { to: "Pipkin", classic: false }, active: null }
          : { incoming: { from: "Quillon", classic: true }, outgoing: null, active: { foe: "Brannoc", yourTurn: true, hp: 19, foeHp: 27 } },
      };
      return i;
    }
    var viewer = kind === "noshare" ? { shared: false } : kind === "nohero"
      ? { shared: true, name: "NewAdventurer", character: null, gold: { text: "4 cp", rank: 31 }, party: null }
      : {
        shared: true, name: "Mirelle",
        character: {
          level: 4, race: "Wood Elf", cls: "ranger", hp: 23, hpMax: 34, ac: 15, speed: 35, xp: 3410, xpFloor: 2700, xpNext: 6500,
          scores: { STR: { score: 12, mod: 1 }, DEX: { score: 17, mod: 3 }, CON: { score: 14, mod: 2 }, INT: { score: 10, mod: 0 }, WIS: { score: 15, mod: 2 }, CHA: { score: 8, mod: -1 } },
          items: ["Longbow", "Shortsword", "Potion of Healing"], spells: ["Hunter's Mark"],
        },
        gold: { text: "2 gp 7 sp", rank: 3 },
        party: { name: "the lantern bearers", members: [
          { name: "Mirelle", you: true, level: 4, cls: "ranger", hp: 23, hpMax: 34 },
          { name: "Brannoc", you: false, level: 5, cls: "fighter", hp: 41, hpMax: 44 },
          { name: "Sister_Ivy", you: false, level: 3, cls: "cleric", hp: 9, hpMax: 24 },
        ] },
        play: {
          gear: {
            size: 8, chosen: true,
            items: [
              { key: 1, name: "Dwarven Warhammer", slot: "weapon", rarity: "uncommon", bonus: "+2 ATK", worn: true, sell: "5 sp" },
              { key: 2, name: "Padded Jerkin", slot: "armor", rarity: "common", bonus: "+1 CON", worn: true, sell: "12 cp" },
              { key: 3, name: "Rusty Shortsword", slot: "weapon", rarity: "common", bonus: "+1 ATK", worn: false, sell: "12 cp" },
              { key: 4, name: "Amulet of Fortune", slot: "trinket", rarity: "rare", bonus: "+1 all", worn: false, sell: "1 gp 5 sp" },
            ],
            shop: { open: true, purse: "2 gp 7 sp", restockInMs: 1100000, full: false, items: [
              { id: "oak_cudgel", name: "Oak Cudgel", slot: "weapon", rarity: "common", bonus: "+1 ATK", price: "2 sp 5 cp", afford: true },
              { id: "chain_shirt", name: "Chain Shirt", slot: "armor", rarity: "uncommon", bonus: "+2 CON", price: "1 gp", afford: true },
              { id: "owl_charm", name: "Owl Charm", slot: "trinket", rarity: "uncommon", bonus: "+2 WIS", price: "1 gp", afford: true },
              { id: "x", name: "Moonsilver Blade", slot: "weapon", rarity: "rare", bonus: "+2 ATK +1 DEX", price: "3 gp", afford: false },
            ] },
          },
          adventure: { chapters: 5, chapterMs: 180000, restMs: 0, last: null, running: {
            quest: "The Drowned Bell", chapter: 3, hearts: 2, maxHearts: 3, passed: 1, xp: 85, gold: "3 sp", nextInMs: 130000, hunt: true, leader: null, party: [],
            scene: "The Sealed Door", setup: "An iron door blocks the way, covered in rust and runes.", pick: 1,
            options: [{ label: "reads the runes", check: "INT +2", by: null }, { label: "puts a shoulder into it", check: "STR +3", by: null }],
          } },
          autohunt: { bouts: 4, wins: 3, losses: 1, xp: 310, gold: "8 sp", nextInMs: 200000, endsInMs: 2400000 },
          huntWaitMs: 0,
          duel: { incoming: null, outgoing: null, active: null },
        },
      };
    return {
      ok: true, connected: true, role: "viewer",
      channel: { id: "1", name: "TavernKeeper", live: true },
      viewer: viewer,
      play: { adventure: true, autohunt: true, hunts: true, duels: true },
      raid: { monster: "Young Green Dragon", cr: "8", ac: 18, hp: 61, hpMax: 136, raids: 2, slain: false, state: "Ready — type !rally in chat to sound the war horn.",
        contributors: [{ name: "Brannoc", damage: 38 }, { name: "Mirelle", damage: 22 }, { name: "Sister_Ivy", damage: 15 }] },
      battle: [{ kind: "party hunt", title: "The Lantern Bearers vs Owlbear", sides: [
        { label: "Party", combatants: [{ name: "Brannoc", hp: 41, hpMax: 44, turn: true, down: false }, { name: "Sister_Ivy", hp: 9, hpMax: 24, turn: false, down: false }] },
        { label: "Monster", combatants: [{ name: "Owlbear", hp: 30, hpMax: 59, turn: false, down: false }] },
      ] }],
      recent: [
        { kind: "hunt", side: "Mirelle", foe: "Goblin Boss", outcome: "win", note: "+200 XP" },
        { kind: "duel", side: "Brannoc", foe: "Quillon", outcome: "win" },
        { kind: "hunt", side: "Quillon", foe: "Ogre", outcome: "loss" },
      ],
      giveaway: { prize: "Steam key: Baldur's Gate 3", cost: "5 sp", maxTickets: 10, open: true, entrants: 14, tickets: 52, winners: [] },
      gold: [{ name: "Brannoc", text: "9 gp 2 sp" }, { name: "Quillon", text: "6 gp" }, { name: "Mirelle", text: "2 gp 7 sp" }, { name: "Sister_Ivy", text: "1 gp 1 sp" }, { name: "Pipkin", text: "8 sp" }],
      guild: { characters: 42, parties: 6, top: [
        { name: "Brannoc", level: 5, race: "Mountain Dwarf", cls: "fighter" },
        { name: "Mirelle", level: 4, race: "Wood Elf", cls: "ranger" },
        { name: "Quillon", level: 4, race: "Tiefling", cls: "warlock" },
      ] },
      delve: {
        running: true, words: { big: "fireball", buff: "bless" },
        floor: 37, best: 42, kills: 3, killsPerFloor: 5, boss: false, farm: 0,
        monster: { icon: "🧛", name: "Vampire Spawn" }, hp: 18420, hpMax: 52310, bossLeft: 0,
        gold: 128400, dps: 2310, renown: 2, runs: 2, blessLeft: 12,
        upgrades: { sword: 31, banner: 18, whet: 9, map: 11 },
        party: [{ name: "Mirelle", cls: "Ranger", level: 4 }, { name: "Brannoc", cls: "Fighter", level: 5 }, { name: "Pipkin", cls: "", level: 0 }],
        partySize: 3,
        mvp: [{ name: "Brannoc", damage: 912000 }, { name: "Mirelle", damage: 455300 }, { name: "Pipkin", damage: 81200 }],
      },
    };
  }

  window.GS = GS;
})();
