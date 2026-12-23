(function () {
  var React = vendetta.metro.common.React;
  var RN = vendetta.metro.common.ReactNative;
  var h = React.createElement;

  var FORMAT = "revenge-backup";
  var SELF = vendetta.plugin.id;
  var LOOSE = "pyoncord/";
  // Discord login tokens never go in the file, wherever a plugin keeps them.
  var TOKEN = /[\w-]{23,30}\.[\w-]{6,7}\.[\w-]{27,}|mfa\.[\w-]{60,}/;

  function native() {
    for (var i = 0; i < arguments.length; i++) {
      try {
        var m = RN.TurboModuleRegistry && RN.TurboModuleRegistry.get(arguments[i]);
        if (m) return m;
      } catch (e) {}
      try {
        var n = window.nativeModuleProxy && window.nativeModuleProxy[arguments[i]];
        if (n) return n;
      } catch (e) {}
    }
    return null;
  }

  function files() {
    var m = native("NativeFileModule", "RTNFileManager", "DCDFileManager");
    if (!m) throw new Error("Discord's file access was not found");
    return m;
  }

  function picker() {
    var m = native("RNDocumentPicker");
    if (!m) throw new Error("The phone's file picker was not found");
    return m;
  }

  function copy(x) {
    return JSON.parse(JSON.stringify(x === undefined ? null : x));
  }

  function isObject(x) {
    return !!x && typeof x === "object" && !Array.isArray(x);
  }

  function clean(x, count) {
    if (typeof x === "string") {
      if (!TOKEN.test(x)) return x;
      count.n++;
      return "";
    }
    if (Array.isArray(x)) return x.map(function (y) { return clean(y, count); });
    if (isObject(x)) {
      var out = {};
      Object.keys(x).forEach(function (k) {
        if (TOKEN.test(k)) count.n++;
        else out[k] = clean(x[k], count);
      });
      return out;
    }
    return x;
  }

  // Runs one job after another, so two writes never overlap.
  function each(list, job) {
    return list.reduce(function (before, item) {
      return before.then(function () { return job(item); });
    }, Promise.resolve());
  }

  function wait(ms) {
    return new Promise(function (done) { setTimeout(done, ms); });
  }

  function store(name) {
    return vendetta.storage.createMMKVBackend(name);
  }

  function readLoose(path) {
    var F = files();
    var full = F.getConstants().DocumentsDirPath + "/" + LOOSE + path;
    return Promise.resolve(F.fileExists(full)).then(function (yes) {
      return yes ? F.readFile(full, "utf8") : null;
    });
  }

  function readLooseJson(path) {
    return readLoose(path).then(function (text) {
      try { return text ? JSON.parse(text) : null; } catch (e) { return null; }
    });
  }

  function writeLoose(path, text) {
    return Promise.resolve(files().writeFile("documents", LOOSE + path, text, "utf8"));
  }

  function newPluginIds(settings, repos) {
    var ids = {};
    Object.keys(settings || {}).forEach(function (id) { ids[id] = 1; });
    Object.keys(repos || {}).forEach(function (url) {
      Object.keys(repos[url] || {}).forEach(function (id) {
        if (id.charAt(0) !== "$") ids[id] = 1;
      });
    });
    return Object.keys(ids);
  }

  // ---------------------------------------------------------------- saving

  function collect() {
    var count = { n: 0 };
    var out = {
      format: FORMAT,
      version: 1,
      made: new Date().toISOString(),
      plugins: {},
      storage: {},
      themes: copy(vendetta.themes.themes) || {},
      settings: clean(copy(vendetta.settings) || {}, count),
      fonts: {},
      loose: {}
    };
    delete out.settings.safeMode;
    var all = copy(vendetta.plugins.plugins) || {};
    Object.keys(all).forEach(function (id) {
      if (id !== SELF) out.plugins[id] = all[id];
    });

    return each(Object.keys(out.plugins), function (id) {
      return Promise.resolve(store(id).get()).then(function (data) {
        out.storage[id] = clean(copy(data), count);
      });
    }).then(function () {
      return store("BUNNY_FONTS").get();
    }).then(function (fonts) {
      out.fonts = copy(fonts) || {};
      return Promise.all([readLooseJson("plugins/settings.json"), readLooseJson("plugins/repositories.json")]);
    }).then(function (r) {
      var paths = ["plugins/settings.json", "plugins/repositories.json",
        "themes/colors/preferences.json", "current-theme.json", "fonts.json"];
      newPluginIds(r[0], r[1]).forEach(function (id) {
        paths.push("plugins/storage/" + id + ".json", "plugins/manifests/" + id + ".json", "plugins/scripts/" + id + ".js");
      });
      return each(paths, function (path) {
        return readLoose(path).then(function (text) {
          if (text === null) return;
          if (/\.js$/.test(path)) { out.loose[path] = text; return; }
          try { out.loose[path] = JSON.stringify(clean(JSON.parse(text), count)); } catch (e) {}
        });
      });
    }).then(function () {
      out.loginsLeftOut = count.n;
      return out;
    });
  }

  function save() {
    var result;
    return collect().then(function (data) {
      result = data;
      return files().writeFile("cache", "revenge-backup.json", JSON.stringify(data), "utf8");
    }).then(function () {
      var P = picker();
      var from = "file://" + files().getConstants().CacheDirPath + "/revenge-backup.json";
      return P.saveDocument({
        sourceUris: [from],
        mimeType: "application/json",
        fileName: "revenge-backup-" + result.made.slice(0, 10) + ".json"
      }).then(function (place) {
        return P.writeDocuments({ sourceUris: [from], uri: place.uri });
      });
    }).then(function (written) {
      var one = Array.isArray(written) ? written[0] : written;
      if (one && one.error) throw new Error(one.error);
      return result;
    }).finally(function () {
      try {
        Promise.resolve(files().removeFile("cache", "revenge-backup.json")).catch(function () {});
      } catch (e) {}
    });
  }

  // -------------------------------------------------------------- restoring

  function check(text) {
    var data;
    try { data = JSON.parse(text); } catch (e) { throw new Error("That file is not a Revenge backup"); }
    if (!isObject(data) || data.format !== FORMAT) throw new Error("That file is not a Revenge backup");
    if (data.version !== 1) throw new Error("That backup needs a newer version of this plugin");
    ["plugins", "storage", "themes", "settings", "fonts", "loose"].forEach(function (k) {
      if (!isObject(data[k])) data[k] = {};
    });
    Object.keys(data.plugins).forEach(function (id) {
      var p = data.plugins[id];
      if (!isObject(p) || !isObject(p.manifest) || typeof p.js !== "string") delete data.plugins[id];
    });
    Object.keys(data.loose).forEach(function (path) {
      if (path.indexOf("..") >= 0 || typeof data.loose[path] !== "string") delete data.loose[path];
    });
    return data;
  }

  function open() {
    var P = picker();
    return P.pick({ type: ["*/*"], mode: "open", allowMultiSelection: false, allowVirtualFiles: false })
      .then(function (list) {
        return P.keepLocalCopy({
          files: [{ uri: list[0].uri, fileName: "revenge-restore.json" }],
          destination: "cachesDirectory"
        });
      })
      .then(function (list) {
        var one = list[0];
        if (!one || !one.localUri) throw new Error((one && one.copyError) || "Could not open that file");
        var path = decodeURIComponent(one.localUri.replace(/^file:\/\//, ""));
        return files().readFile(path, "utf8");
      })
      .then(check);
  }

  // Writes a store, reads it back, and tries again if something else got in between.
  function writeStore(name, data) {
    var want = JSON.stringify(data);
    function go(left) {
      return Promise.resolve(store(name).set(data)).then(function () {
        return store(name).get();
      }).then(function (now) {
        if (JSON.stringify(now) === want) return;
        if (!left) throw new Error("Could not write " + name);
        return wait(500).then(function () { return go(left - 1); });
      });
    }
    return go(3);
  }

  function mergeInto(live, extra) {
    Object.keys(extra).forEach(function (k) { live[k] = copy(extra[k]); });
  }

  function restore(data) {
    var livePlugins = vendetta.plugins.plugins;
    var ids = Object.keys(data.plugins).filter(function (id) { return id !== SELF; });
    var plugins = {};
    ids.forEach(function (id) { plugins[id] = data.plugins[id]; });

    // A running plugin would write its old settings back over the restored ones.
    ids.forEach(function (id) {
      try {
        if (livePlugins[id] && livePlugins[id].enabled) vendetta.plugins.stopPlugin(id, false);
      } catch (e) {}
    });

    return wait(300).then(function () {
      return each(ids, function (id) {
        var s = data.storage[id];
        if (s && typeof s === "object") return writeStore(id, s);
      });
    }).then(function () {
      var themes = vendetta.themes.themes;
      var picked = Object.keys(data.themes).some(function (k) { return data.themes[k] && data.themes[k].selected; });
      if (picked) Object.keys(themes).forEach(function (k) { themes[k].selected = false; });
      mergeInto(themes, data.themes);
      delete data.settings.safeMode;
      mergeInto(vendetta.settings, data.settings);
      mergeInto(livePlugins, plugins);
      // Each change above starts its own save; let those finish, then write the final state once.
      return wait(1500);
    }).then(function () {
      return writeStore("VENDETTA_THEMES", copy(vendetta.themes.themes) || {});
    }).then(function () {
      return writeStore("VENDETTA_SETTINGS", copy(vendetta.settings) || {});
    }).then(function () {
      return writeStore("VENDETTA_PLUGINS", copy(livePlugins) || {});
    }).then(function () {
      return store("BUNNY_FONTS").get();
    }).then(function (fonts) {
      var all = copy(fonts) || {};
      mergeInto(all, data.fonts);
      return writeStore("BUNNY_FONTS", all);
    }).then(function () {
      return each(Object.keys(data.loose), function (path) {
        if (path !== "plugins/settings.json" && path !== "plugins/repositories.json") {
          return writeLoose(path, data.loose[path]);
        }
        return readLooseJson(path).then(function (now) {
          var all = isObject(now) ? now : {};
          mergeInto(all, JSON.parse(data.loose[path]));
          return writeLoose(path, JSON.stringify(all));
        });
      });
    });
  }

  // Discord's paperclip asks for "any app with files", which some phones answer
  // with the photo screen. Asking to open a document always gets the file browser.
  var undo = [];
  var seen = { phone: false, button: false, attach: false, taps: 0, files: 0, photos: 0, by: "", error: "" };

  function filesButtonOn() {
    return vendetta.plugin.storage.filesButton !== false;
  }

  // Swaps one function on an object, even when plain assignment is refused.
  var timers = [];
  var myAttach = null;

  function sizeOf(file) {
    return new Promise(function (done) {
      if (!/^image\//.test(file.type || "") || !RN.Image || !RN.Image.getSize) return done({});
      var late = setTimeout(function () { done({}); }, 3000);
      function finish(size) { clearTimeout(late); done(size); }
      try {
        RN.Image.getSize(file.uri, function (w, h) { finish({ width: w, height: h }); }, function () { finish({}); });
      } catch (e) { finish({}); }
    });
  }

  // The same steps as Discord's own Files button, always with the file browser.
  function openFilesFor(o) {
    if (o.onDismissKeyboard) o.onDismissKeyboard();
    return Promise.resolve().then(function () {
      return picker().pick({
        type: ["*/*"],
        mode: "open",
        allowMultiSelection: !(o.uploadLimit <= 1),
        allowVirtualFiles: false
      });
    }).catch(function (e) {
      if (!e || e.code !== "OPERATION_CANCELED") {
        seen.error = String((e && e.message) || e);
        vendetta.ui.toasts.showToast("Could not open files: " + seen.error);
      }
      return [];
    }).then(function (list) {
      if (o.onRestoreKeyboard) o.onRestoreKeyboard();
      if (!list || !list.length) return;
      return Promise.all(list.map(function (file, i) {
        return sizeOf(file).then(function (size) {
          return {
            id: file.uri + "-" + Date.now() + "-" + i,
            uri: file.uri,
            originalUri: file.uri,
            filename: file.name || file.uri.split("/").pop(),
            mimeType: file.type || undefined,
            channelId: o.channel && o.channel.id,
            platform: 0,
            origin: 0,
            width: size.width,
            height: size.height
          };
        });
      })).then(function (items) { o.onSelectFiles(items); });
    });
  }

  // Another plugin can replace this function after us, so it is put back a few times.
  function fixAttach() {
    var m;
    try { m = vendetta.metro.findByProps("handleAttachFile", "addImagesFromPicker"); } catch (e) {}
    if (!m || (myAttach && m.handleAttachFile === myAttach)) return;
    seen.attach = swap(m, "handleAttachFile", function (original) {
      myAttach = function (options) {
        seen.taps++;
        var o = options || {};
        if (!filesButtonOn() || (o.extensions && o.extensions.length) || !o.onSelectFiles) {
          return original.apply(this, arguments);
        }
        return openFilesFor(o);
      };
      return myAttach;
    });
  }

  function pluginName(id) {
    var p = vendetta.plugins.plugins[id];
    return (p && p.manifest && p.manifest.name) || id;
  }

  // Names the plugin in a stack trace: Revenge labels each plugin's code with its address.
  function whoCalled() {
    var stack = String(new Error().stack || "");
    return Object.keys(vendetta.plugins.plugins).filter(function (id) {
      return id !== SELF && stack.indexOf(id) >= 0;
    }).map(pluginName).join(", ");
  }

  function suspects() {
    var words = /handleAttachFile|handleViewAllDialog|handleDocumentSelection|launchImageLibrary|DocumentPicker|ImagePicker|MediaKeyboard/;
    try {
      var all = vendetta.plugins.plugins;
      return Object.keys(all).filter(function (id) {
        return id !== SELF && all[id].enabled && words.test(all[id].js || "");
      }).map(pluginName).join(", ");
    } catch (e) { return ""; }
  }

  function swap(m, name, make) {
    if (!m || typeof m[name] !== "function") return false;
    var own = Object.prototype.hasOwnProperty.call(m, name);
    var original = m[name];
    var mine = make(original);
    try { m[name] = mine; } catch (e) {}
    if (m[name] !== mine) {
      try { Object.defineProperty(m, name, { value: mine, configurable: true, writable: true }); } catch (e) {}
    }
    if (m[name] !== mine) return false;
    undo.push(function () {
      if (m[name] !== mine) return;
      if (own) m[name] = original;
      else delete m[name];
    });
    return true;
  }

  function fixFilesButton() {
    fixAttach();
    [2000, 6000, 15000].forEach(function (ms) { timers.push(setTimeout(fixAttach, ms)); });

    // The phone's picker, used by everything that opens files.
    seen.phone = swap(native("RNDocumentPicker"), "pick", function (original) {
      return function (options) {
        var o = Object.assign({}, options);
        if (filesButtonOn()) o.mode = "open";
        seen.files++;
        return original.call(this, o);
      };
    });

    // Discord's own step for the paperclip, in case it holds another copy of the picker.
    try {
      seen.button = swap(vendetta.metro.findByProps("handleDocumentSelection"), "handleDocumentSelection", function (original) {
        return function (options) {
          var o = options || {};
          var limited = (o.extensions && o.extensions.length) || (o.types && o.types.length);
          if (!filesButtonOn() || limited) return original.apply(this, arguments);
          return Promise.resolve().then(function () {
            return picker().pick({
              type: ["*/*"],
              mode: "open",
              allowMultiSelection: o.pickMultiple !== false,
              allowVirtualFiles: false
            });
          }).catch(function (e) {
            if (e && e.code === "OPERATION_CANCELED") return undefined;
            seen.error = String((e && e.message) || e);
            vendetta.ui.toasts.showToast("Could not open files: " + seen.error);
            return undefined;
          });
        };
      });
    } catch (e) {
      seen.error = String((e && e.message) || e);
    }

    // Only counted, so the settings page can tell which button really opened the photo screen.
    swap(native("ImagePickerManager"), "launchImageLibrary", function (original) {
      return function () {
        seen.photos++;
        try { seen.by = whoCalled(); } catch (e) {}
        return original.apply(this, arguments);
      };
    });
  }

  function filesReport() {
    function yes(x) { return x ? "yes" : "no"; }
    var s = suspects();
    return "Fix on: " + yes(seen.attach) + "/" + yes(seen.button) + "/" + yes(seen.phone) +
      ". Files taps: " + seen.taps + ". Files opened: " + seen.files + ". Photos opened: " + seen.photos +
      (seen.by ? " by " + seen.by : "") + "." +
      " Plugins touching this: " + (s || "none") + "." +
      (seen.error ? " Error: " + seen.error : "");
  }

  // Puts the backup in the message box of the chat that is open, without any picker.
  function attach() {
    var selected = vendetta.metro.findByStoreName("SelectedChannelStore");
    var channelId = selected && selected.getChannelId();
    if (!channelId) throw new Error("open a chat first, then come back here");
    var media = vendetta.metro.findByProps("addImagesFromPicker", "handleAttachFile");
    if (!media) throw new Error("Discord's attach step was not found");
    var channels = vendetta.metro.findByStoreName("ChannelStore");
    var channel = channels && channels.getChannel(channelId);
    return collect().then(function (data) {
      var name = "revenge-backup-" + data.made.slice(0, 10) + ".json";
      return Promise.resolve(files().writeFile("cache", name, JSON.stringify(data), "utf8")).then(function () {
        var uri = "file://" + files().getConstants().CacheDirPath + "/" + name;
        media.addImagesFromPicker(channelId, [{
          id: name + Date.now(),
          uri: uri,
          originalUri: uri,
          filename: name,
          mimeType: "application/json",
          channelId: channelId,
          platform: 0,
          origin: 0
        }], 0);
        return "Added to " + ((channel && channel.name) || "the chat you had open") + ". Go back there and press send.";
      });
    });
  }

  function restart() {
    var m = native("BundleUpdaterManager");
    if (m && m.reload) m.reload();
    else vendetta.ui.toasts.showToast("Close Discord fully and open it again");
  }

  // ------------------------------------------------------------------ page

  function plural(n, word) {
    return n + " " + word + (n === 1 ? "" : "s");
  }

  function summary(data) {
    var fonts = Object.keys(data.fonts).filter(function (k) { return k !== "__selected"; }).length;
    var parts = [plural(Object.keys(data.plugins).length, "plugin"), plural(Object.keys(data.themes).length, "theme")];
    if (fonts) parts.push(plural(fonts, "font"));
    return parts.join(", ");
  }

  function Settings() {
    var redraw = React.useReducer(function (n) { return n + 1; }, 0)[1];
    var s = React.useRef({ busy: "", note: "", found: null, done: false }).current;
    var ui = vendetta.metro.findByProps("TableSwitchRow", "TableRowGroup") || {};
    var TableRow = ui.TableRow || (vendetta.metro.findByProps("TableRow") || {}).TableRow;

    function run(label, job) {
      if (s.busy) return;
      s.busy = label;
      s.note = "";
      redraw();
      Promise.resolve().then(job).then(function (note) {
        s.note = note || "";
      }, function (e) {
        var text = String((e && e.message) || e);
        s.note = (e && e.code === "OPERATION_CANCELED") || /cancel/i.test(text) ? "Cancelled" : "Did not work: " + text;
      }).then(function () {
        s.busy = "";
        redraw();
      });
    }

    function row(label, text, press) {
      return h(TableRow, { key: label, label: label, subLabel: text, disabled: !!s.busy, onPress: press });
    }

    function group(title, rows) {
      return h(RN.View, { key: title, style: { marginBottom: 16 } },
        h.apply(null, [ui.TableRowGroup, { title: title }].concat(rows)));
    }

    var parts = [
      group("Save", [
        row("Save backup", "Plugins, their settings, themes, fonts and Revenge settings", function () {
          run("Saving...", function () {
            return save().then(function (data) {
              return "Saved " + summary(data) + "." +
                (data.loginsLeftOut ? " Discord logins were left out." : "");
            });
          });
        }),
        row("Attach backup to a chat", "Adds it to the chat you had open. You press send yourself. Use a private chat", function () {
          run("Attaching...", attach);
        })
      ]),
      group("Restore", [
        row("Open backup", "Pick a backup file. Nothing changes until you confirm", function () {
          run("Opening...", function () {
            s.found = null;
            return open().then(function (data) { s.found = data; });
          });
        })
      ])
    ];

    if (s.found) {
      parts.push(group("Backup from " + String(s.found.made).slice(0, 10), [
        row("Restore this", summary(s.found) + ". Replaces the same ones here, keeps the rest", function () {
          run("Restoring...", function () {
            return restore(s.found).then(function () {
              s.found = null;
              s.done = true;
              return "Restored. Restart to finish.";
            });
          });
        })
      ]));
    }
    if (s.done) {
      parts.push(group("Last step", [
        row("Restart Discord", "Your plugins and theme load after this", restart)
      ]));
    }
    if (ui.TableSwitchRow) {
      parts.push(group("Discord", [
        h(ui.TableSwitchRow, {
          key: "files",
          label: "Fix the Files button",
          subLabel: "The paperclip in chats opens your files, not the photo screen",
          value: filesButtonOn(),
          onValueChange: function (on) {
            vendetta.plugin.storage.filesButton = !!on;
            redraw();
          }
        }),
        h(TableRow, { key: "check", label: "Files button check", subLabel: filesReport() })
      ]));
    }
    if (s.busy || s.note) {
      parts.push(h(ui.TableRowGroup, { key: "status", title: "Status" },
        h(TableRow, { label: s.busy || s.note })));
    }
    return h(RN.ScrollView, { style: { flex: 1 }, contentContainerStyle: { padding: 16, paddingBottom: 64 } }, parts);
  }

  return {
    onLoad: fixFilesButton,
    onUnload: function () {
      timers.splice(0).forEach(clearTimeout);
      undo.splice(0).reverse().forEach(function (f) { f(); });
    },
    settings: Settings
  };
})()
