// ==UserScript==
// @name         Tweeb
// @namespace    http://tampermonkey.net/
// @version      13.12.26
// @description  Tweeb: Userscript for twitter
// @author       Shinon
// @match        https://twitter.com/*
// @match        https://x.com/*
// @match        https://pro.x.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=twitter.com
// @require      https://cdnjs.cloudflare.com/ajax/libs/humanize-duration/3.32.1/humanize-duration.min.js
// @updateURL    https://github.com/Ristellise/Tweeb.user.js/raw/refs/heads/main/Tweeb.user.js
// @grant        unsafeWindow
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_addElement
// @run-at document-start
// ==/UserScript==

// bundle xhook.min.js with modified window -> unsafeWindow
// if (unsafeWindow) window = unsafeWindow;
//XHook - v1.6.2 - https://github.com/jpillora/xhook
//Jaime Pillora <dev@jpillora.com> - MIT Copyright 2023
var xhook = (function () {
  "use strict";

  const slice = (o, n) => Array.prototype.slice.call(o, n);

  let result = null;

  //find global object
  if (
    typeof WorkerGlobalScope !== "undefined" &&
    self instanceof WorkerGlobalScope
  ) {
    result = self;
  } else if (typeof global !== "undefined") {
    result = global;
  } else if (unsafeWindow) {
    result = unsafeWindow;
  } else if (window) {
    result = window;
  }

  const windowRef = result;
  const documentRef = result.document;

  const UPLOAD_EVENTS = ["load", "loadend", "loadstart"];
  const COMMON_EVENTS = ["progress", "abort", "error", "timeout"];

  const depricatedProp = (p) =>
    ["returnValue", "totalSize", "position"].includes(p);

  const mergeObjects = function (src, dst) {
    for (let k in src) {
      if (depricatedProp(k)) {
        continue;
      }
      const v = src[k];
      try {
        dst[k] = v;
      } catch (error) { }
    }
    return dst;
  };

  //proxy events from one emitter to another
  const proxyEvents = function (events, src, dst) {
    const p = (event) =>
      function (e) {
        const clone = {};
        //copies event, with dst emitter inplace of src
        for (let k in e) {
          if (depricatedProp(k)) {
            continue;
          }
          const val = e[k];
          clone[k] = val === src ? dst : val;
        }
        //emits out the dst
        return dst.dispatchEvent(event, clone);
      };
    //dont proxy manual events
    for (let event of Array.from(events)) {
      if (dst._has(event)) {
        src[`on${event}`] = p(event);
      }
    }
  };

  //create fake event
  const fakeEvent = function (type) {
    if (documentRef && documentRef.createEventObject != null) {
      const msieEventObject = documentRef.createEventObject();
      msieEventObject.type = type;
      return msieEventObject;
    }
    // on some platforms like android 4.1.2 and safari on windows, it appears
    // that new Event is not allowed
    try {
      return new Event(type);
    } catch (error) {
      return { type };
    }
  };

  //tiny event emitter
  const EventEmitter = function (nodeStyle) {
    //private
    let events = {};
    const listeners = (event) => events[event] || [];
    //public
    const emitter = {};
    emitter.addEventListener = function (event, callback, i) {
      events[event] = listeners(event);
      if (events[event].indexOf(callback) >= 0) {
        return;
      }
      i = i === undefined ? events[event].length : i;
      events[event].splice(i, 0, callback);
    };
    emitter.removeEventListener = function (event, callback) {
      //remove all
      if (event === undefined) {
        events = {};
        return;
      }
      //remove all of type event
      if (callback === undefined) {
        events[event] = [];
      }
      //remove particular handler
      const i = listeners(event).indexOf(callback);
      if (i === -1) {
        return;
      }
      listeners(event).splice(i, 1);
    };
    emitter.dispatchEvent = function () {
      const args = slice(arguments);
      const event = args.shift();
      if (!nodeStyle) {
        args[0] = mergeObjects(args[0], fakeEvent(event));
        Object.defineProperty(args[0], "target", {
          writable: false,
          value: this,
        });
      }
      const legacylistener = emitter[`on${event}`];
      if (legacylistener) {
        legacylistener.apply(emitter, args);
      }
      const iterable = listeners(event).concat(listeners("*"));
      for (let i = 0; i < iterable.length; i++) {
        const listener = iterable[i];
        listener.apply(emitter, args);
      }
    };
    emitter._has = (event) => !!(events[event] || emitter[`on${event}`]);
    //add extra aliases
    if (nodeStyle) {
      emitter.listeners = (event) => slice(listeners(event));
      emitter.on = emitter.addEventListener;
      emitter.off = emitter.removeEventListener;
      emitter.fire = emitter.dispatchEvent;
      emitter.once = function (e, fn) {
        var fire = function () {
          emitter.off(e, fire);
          return fn.apply(null, arguments);
        };
        return emitter.on(e, fire);
      };
      emitter.destroy = () => (events = {});
    }

    return emitter;
  };

  //helper
  const CRLF = "\r\n";

  const objectToString = function (headersObj) {
    const entries = Object.entries(headersObj);

    const headers = entries.map(([name, value]) => {
      return `${name.toLowerCase()}: ${value}`;
    });

    return headers.join(CRLF);
  };

  const stringToObject = function (headersString, dest) {
    const headers = headersString.split(CRLF);
    if (dest == null) {
      dest = {};
    }

    for (let header of headers) {
      if (/([^:]+):\s*(.+)/.test(header)) {
        const name = RegExp.$1 != null ? RegExp.$1.toLowerCase() : undefined;
        const value = RegExp.$2;
        if (dest[name] == null) {
          dest[name] = value;
        }
      }
    }

    return dest;
  };

  const convert = function (headers, dest) {
    switch (typeof headers) {
      case "object": {
        return objectToString(headers);
      }
      case "string": {
        return stringToObject(headers, dest);
      }
    }

    return [];
  };

  var headers = { convert };

  //global set of hook functions,
  //uses event emitter to store hooks
  const hooks = EventEmitter(true);

  const nullify = (res) => (res === undefined ? null : res);

  //browser's XMLHttpRequest
  const Native$1 = windowRef.XMLHttpRequest;

  //xhook's XMLHttpRequest
  const Xhook$1 = function () {
    const ABORTED = -1;
    const xhr = new Native$1();

    //==========================
    // Extra state
    const request = {};
    let status = null;
    let hasError = undefined;
    let transiting = undefined;
    let response = undefined;
    var currentState = 0;

    //==========================
    // Private API

    //read results from real xhr into response
    const readHead = function () {
      // Accessing attributes on an aborted xhr object will
      // throw an 'c00c023f error' in IE9 and lower, don't touch it.
      response.status = status || xhr.status;
      if (status !== ABORTED) {
        response.statusText = xhr.statusText;
      }
      if (status !== ABORTED) {
        const object = headers.convert(xhr.getAllResponseHeaders());
        for (let key in object) {
          const val = object[key];
          if (!response.headers[key]) {
            const name = key.toLowerCase();
            response.headers[name] = val;
          }
        }
        return;
      }
    };

    const readBody = function () {
      //https://xhr.spec.whatwg.org/
      if (!xhr.responseType || xhr.responseType === "text") {
        response.text = xhr.responseText;
        response.data = xhr.responseText;
        try {
          response.xml = xhr.responseXML;
        } catch (error) { }
        // unable to set responseXML due to response type, we attempt to assign responseXML
        // when the type is text even though it's against the spec due to several libraries
        // and browser vendors who allow this behavior. causing these requests to fail when
        // xhook is installed on a page.
      } else if (xhr.responseType === "document") {
        response.xml = xhr.responseXML;
        response.data = xhr.responseXML;
      } else {
        response.data = xhr.response;
      }
      //new in some browsers
      if ("responseURL" in xhr) {
        response.finalUrl = xhr.responseURL;
      }
    };

    //write response into facade xhr
    const writeHead = function () {
      facade.status = response.status;
      facade.statusText = response.statusText;
    };

    const writeBody = function () {
      if ("text" in response) {
        facade.responseText = response.text;
      }
      if ("xml" in response) {
        facade.responseXML = response.xml;
      }
      if ("data" in response) {
        facade.response = response.data;
      }
      if ("finalUrl" in response) {
        facade.responseURL = response.finalUrl;
      }
    };

    const emitFinal = function () {
      if (!hasError) {
        facade.dispatchEvent("load", {});
      }
      facade.dispatchEvent("loadend", {});
      if (hasError) {
        facade.readyState = 0;
      }
    };

    //ensure ready state 0 through 4 is handled
    const emitReadyState = function (n) {
      while (n > currentState && currentState < 4) {
        facade.readyState = ++currentState;
        // make fake events for libraries that actually check the type on
        // the event object
        if (currentState === 1) {
          facade.dispatchEvent("loadstart", {});
        }
        if (currentState === 2) {
          writeHead();
        }
        if (currentState === 4) {
          writeHead();
          writeBody();
        }
        facade.dispatchEvent("readystatechange", {});
        //delay final events incase of error
        if (currentState === 4) {
          if (request.async === false) {
            emitFinal();
          } else {
            setTimeout(emitFinal, 0);
          }
        }
      }
    };

    //control facade ready state
    const setReadyState = function (n) {
      //emit events until readyState reaches 4
      if (n !== 4) {
        emitReadyState(n);
        return;
      }
      //before emitting 4, run all 'after' hooks in sequence
      const afterHooks = hooks.listeners("after");
      var process = function () {
        if (afterHooks.length > 0) {
          //execute each 'before' hook one at a time
          const hook = afterHooks.shift();
          if (hook.length === 2) {
            hook(request, response);
            process();
          } else if (hook.length === 3 && request.async) {
            hook(request, response, process);
          } else {
            process();
          }
        } else {
          //response ready for reading
          emitReadyState(4);
        }
        return;
      };
      process();
    };

    //==========================
    // Facade XHR
    var facade = EventEmitter();
    request.xhr = facade;

    // Handle the underlying ready state
    xhr.onreadystatechange = function (event) {
      //pull status and headers
      try {
        if (xhr.readyState === 2) {
          readHead();
        }
      } catch (error) { }
      //pull response data
      if (xhr.readyState === 4) {
        transiting = false;
        readHead();
        readBody();
      }

      setReadyState(xhr.readyState);
    };

    //mark this xhr as errored
    const hasErrorHandler = function () {
      hasError = true;
    };
    facade.addEventListener("error", hasErrorHandler);
    facade.addEventListener("timeout", hasErrorHandler);
    facade.addEventListener("abort", hasErrorHandler);
    // progress means we're current downloading...
    facade.addEventListener("progress", function (event) {
      if (currentState < 3) {
        setReadyState(3);
      } else if (xhr.readyState <= 3) {
        //until ready (4), each progress event is followed by readystatechange...
        facade.dispatchEvent("readystatechange", {}); //TODO fake an XHR event
      }
    });

    // initialise 'withCredentials' on facade xhr in browsers with it
    // or if explicitly told to do so
    if ("withCredentials" in xhr) {
      facade.withCredentials = false;
    }
    facade.status = 0;

    // initialise all possible event handlers
    for (let event of Array.from(COMMON_EVENTS.concat(UPLOAD_EVENTS))) {
      facade[`on${event}`] = null;
    }

    facade.open = function (method, url, async, user, pass) {
      // Initailize empty XHR facade
      currentState = 0;
      hasError = false;
      transiting = false;
      //reset request
      request.headers = {};
      request.headerNames = {};
      request.status = 0;
      request.method = method;
      request.url = url;
      request.async = async !== false;
      request.user = user;
      request.pass = pass;
      //reset response
      response = {};
      response.headers = {};
      // openned facade xhr (not real xhr)
      setReadyState(1);
    };

    facade.send = function (body) {
      //read xhr settings before hooking
      let k, modk;
      for (k of ["type", "timeout", "withCredentials"]) {
        modk = k === "type" ? "responseType" : k;
        if (modk in facade) {
          request[k] = facade[modk];
        }
      }

      request.body = body;
      const send = function () {
        //proxy all events from real xhr to facade
        proxyEvents(COMMON_EVENTS, xhr, facade);
        //proxy all upload events from the real to the upload facade
        if (facade.upload) {
          proxyEvents(
            COMMON_EVENTS.concat(UPLOAD_EVENTS),
            xhr.upload,
            facade.upload,
          );
        }

        //prepare request all at once
        transiting = true;
        //perform open
        xhr.open(
          request.method,
          request.url,
          request.async,
          request.user,
          request.pass,
        );

        //write xhr settings
        for (k of ["type", "timeout", "withCredentials"]) {
          modk = k === "type" ? "responseType" : k;
          if (k in request) {
            xhr[modk] = request[k];
          }
        }

        //insert headers
        for (let header in request.headers) {
          const value = request.headers[header];
          if (header) {
            xhr.setRequestHeader(header, value);
          }
        }
        //real send!
        xhr.send(request.body);
      };

      const beforeHooks = hooks.listeners("before");
      //process beforeHooks sequentially
      var process = function () {
        if (!beforeHooks.length) {
          return send();
        }
        //go to next hook OR optionally provide response
        const done = function (userResponse) {
          //break chain - provide dummy response (readyState 4)
          if (
            typeof userResponse === "object" &&
            (typeof userResponse.status === "number" ||
              typeof response.status === "number")
          ) {
            mergeObjects(userResponse, response);
            if (!("data" in userResponse)) {
              userResponse.data = userResponse.response || userResponse.text;
            }
            setReadyState(4);
            return;
          }
          //continue processing until no beforeHooks left
          process();
        };
        //specifically provide headers (readyState 2)
        done.head = function (userResponse) {
          mergeObjects(userResponse, response);
          setReadyState(2);
        };
        //specifically provide partial text (responseText  readyState 3)
        done.progress = function (userResponse) {
          mergeObjects(userResponse, response);
          setReadyState(3);
        };

        const hook = beforeHooks.shift();
        //async or sync?
        if (hook.length === 1) {
          done(hook(request));
        } else if (hook.length === 2 && request.async) {
          //async handlers must use an async xhr
          hook(request, done);
        } else {
          //skip async hook on sync requests
          done();
        }
        return;
      };
      //kick off
      process();
    };

    facade.abort = function () {
      status = ABORTED;
      if (transiting) {
        xhr.abort(); //this will emit an 'abort' for us
      } else {
        facade.dispatchEvent("abort", {});
      }
    };

    facade.setRequestHeader = function (header, value) {
      //the first header set is used for all future case-alternatives of 'name'
      const lName = header != null ? header.toLowerCase() : undefined;
      const name = (request.headerNames[lName] =
        request.headerNames[lName] || header);
      //append header to any previous values
      if (request.headers[name]) {
        value = request.headers[name] + ", " + value;
      }
      request.headers[name] = value;
    };
    facade.getResponseHeader = (header) =>
      nullify(response.headers[header ? header.toLowerCase() : undefined]);

    facade.getAllResponseHeaders = () =>
      nullify(headers.convert(response.headers));

    //proxy call only when supported
    if (xhr.overrideMimeType) {
      facade.overrideMimeType = function () {
        xhr.overrideMimeType.apply(xhr, arguments);
      };
    }

    //create emitter when supported
    if (xhr.upload) {
      let up = EventEmitter();
      facade.upload = up;
      request.upload = up;
    }

    facade.UNSENT = 0;
    facade.OPENED = 1;
    facade.HEADERS_RECEIVED = 2;
    facade.LOADING = 3;
    facade.DONE = 4;

    // fill in default values for an empty XHR object according to the spec
    facade.response = "";
    facade.responseText = "";
    facade.responseXML = null;
    facade.readyState = 0;
    facade.statusText = "";

    return facade;
  };

  Xhook$1.UNSENT = 0;
  Xhook$1.OPENED = 1;
  Xhook$1.HEADERS_RECEIVED = 2;
  Xhook$1.LOADING = 3;
  Xhook$1.DONE = 4;

  //patch interface
  var XMLHttpRequest = {
    patch() {
      if (Native$1) {
        windowRef.XMLHttpRequest = Xhook$1;
      }
    },
    unpatch() {
      if (Native$1) {
        windowRef.XMLHttpRequest = Native$1;
      }
    },
    Native: Native$1,
    Xhook: Xhook$1,
  };

  /******************************************************************************
  Copyright (c) Microsoft Corporation.

  Permission to use, copy, modify, and/or distribute this software for any
  purpose with or without fee is hereby granted.

  THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
  REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
  AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
  INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
  LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
  OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
  PERFORMANCE OF THIS SOFTWARE.
  ***************************************************************************** */

  function __rest(s, e) {
    var t = {};
    for (var p in s)
      if (Object.prototype.hasOwnProperty.call(s, p) && e.indexOf(p) < 0)
        t[p] = s[p];
    if (s != null && typeof Object.getOwnPropertySymbols === "function")
      for (var i = 0, p = Object.getOwnPropertySymbols(s); i < p.length; i++) {
        if (
          e.indexOf(p[i]) < 0 &&
          Object.prototype.propertyIsEnumerable.call(s, p[i])
        )
          t[p[i]] = s[p[i]];
      }
    return t;
  }

  function __awaiter(thisArg, _arguments, P, generator) {
    function adopt(value) {
      return value instanceof P
        ? value
        : new P(function (resolve) {
          resolve(value);
        });
    }
    return new (P || (P = Promise))(function (resolve, reject) {
      function fulfilled(value) {
        try {
          step(generator.next(value));
        } catch (e) {
          reject(e);
        }
      }
      function rejected(value) {
        try {
          step(generator["throw"](value));
        } catch (e) {
          reject(e);
        }
      }
      function step(result) {
        result.done
          ? resolve(result.value)
          : adopt(result.value).then(fulfilled, rejected);
      }
      step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
  }

  //browser's fetch
  const Native = windowRef.fetch;
  function copyToObjFromRequest(req) {
    const copyedKeys = [
      "method",
      "headers",
      "body",
      "mode",
      "credentials",
      "cache",
      "redirect",
      "referrer",
      "referrerPolicy",
      "integrity",
      "keepalive",
      "signal",
      "url",
    ];
    let copyedObj = {};
    copyedKeys.forEach((key) => (copyedObj[key] = req[key]));
    return copyedObj;
  }
  function covertHeaderToPlainObj(headers) {
    if (headers instanceof Headers) {
      return covertTDAarryToObj([...headers.entries()]);
    }
    if (Array.isArray(headers)) {
      return covertTDAarryToObj(headers);
    }
    return headers;
  }
  function covertTDAarryToObj(input) {
    return input.reduce((prev, [key, value]) => {
      prev[key] = value;
      return prev;
    }, {});
  }
  /**
   * if fetch(hacked by Xhook) accept a Request as a first parameter, it will be destrcuted to a plain object.
   * Finally the whole network request was convert to fectch(Request.url, other options)
   */
  const Xhook = function (input, init = { headers: {} }) {
    let options = Object.assign(Object.assign({}, init), { isFetch: true });
    if (input instanceof Request) {
      const requestObj = copyToObjFromRequest(input);
      const prevHeaders = Object.assign(
        Object.assign({}, covertHeaderToPlainObj(requestObj.headers)),
        covertHeaderToPlainObj(options.headers),
      );
      options = Object.assign(
        Object.assign(Object.assign({}, requestObj), init),
        { headers: prevHeaders, acceptedRequest: true },
      );
    } else {
      options.url = input;
    }
    const beforeHooks = hooks.listeners("before");
    const afterHooks = hooks.listeners("after");
    return new Promise(function (resolve, reject) {
      let fullfiled = resolve;
      const processAfter = function (response) {
        if (!afterHooks.length) {
          return fullfiled(response);
        }
        const hook = afterHooks.shift();
        if (hook.length === 2) {
          hook(options, response);
          return processAfter(response);
        } else if (hook.length === 3) {
          return hook(options, response, processAfter);
        } else {
          return processAfter(response);
        }
      };
      const done = function (userResponse) {
        if (userResponse !== undefined) {
          const response = new Response(
            userResponse.body || userResponse.text,
            userResponse,
          );
          resolve(response);
          processAfter(response);
          return;
        }
        //continue processing until no hooks left
        processBefore();
      };
      const processBefore = function () {
        if (!beforeHooks.length) {
          send();
          return;
        }
        const hook = beforeHooks.shift();
        if (hook.length === 1) {
          return done(hook(options));
        } else if (hook.length === 2) {
          return hook(options, done);
        }
      };
      const send = () =>
        __awaiter(this, void 0, void 0, function* () {
          const { url, isFetch, acceptedRequest } = options,
            restInit = __rest(options, ["url", "isFetch", "acceptedRequest"]);
          if (
            input instanceof Request &&
            restInit.body instanceof ReadableStream
          ) {
            restInit.body = yield new Response(restInit.body).text();
          }
          return Native(url, restInit)
            .then((response) => processAfter(response))
            .catch(function (err) {
              fullfiled = reject;
              processAfter(err);
              return reject(err);
            });
        });
      processBefore();
    });
  };
  //patch interface
  var fetch = {
    patch() {
      if (Native) {
        windowRef.fetch = Xhook;
      }
    },
    unpatch() {
      if (Native) {
        windowRef.fetch = Native;
      }
    },
    Native,
    Xhook,
  };

  //the global hooks event emitter is also the global xhook object
  //(not the best decision in hindsight)
  const xhook = hooks;
  xhook.EventEmitter = EventEmitter;
  //modify hooks
  xhook.before = function (handler, i) {
    if (handler.length < 1 || handler.length > 2) {
      throw "invalid hook";
    }
    return xhook.on("before", handler, i);
  };
  xhook.after = function (handler, i) {
    if (handler.length < 2 || handler.length > 3) {
      throw "invalid hook";
    }
    return xhook.on("after", handler, i);
  };

  //globally enable/disable
  xhook.enable = function () {
    XMLHttpRequest.patch();
    fetch.patch();
  };
  xhook.disable = function () {
    XMLHttpRequest.unpatch();
    fetch.unpatch();
  };
  //expose native objects
  xhook.XMLHttpRequest = XMLHttpRequest.Native;
  xhook.fetch = fetch.Native;

  //expose helpers
  xhook.headers = headers.convert;

  //enable by default
  xhook.enable();

  return xhook;
})();
//# sourceMappingURL=xhook.min.js.map

// End xhook mod

// webpack hook for regular

/*
  >: Global defines.
*/

var _ = null;
tweebGlobalAdded = -1;
sessionTweetStore = {};

function ulog(...args) {
  console.log(`%c[Tweeb]`, "color:#8bdffe", ...args);
}

function saveData(data, fileName) {
  var a = document.createElement("a");
  var json = JSON.stringify(data),
    blob = new Blob([json], {
      type: "text/json",
    }),
    url = window.URL.createObjectURL(blob);
  a.href = url;
  a.download = fileName;
  a.click();
  window.URL.revokeObjectURL(url);
}

function uLogTimelineError(timelineType, ...args) {
  ulog(`Cannot find instructions for timeline @ ${timelineType}:`, ...args);
}

/**
 * Attempts to remove grok buttons for a given entry
 * @param {object} entry
 * @returns
 */
function yeetGrok(entry) {
  // Coalesce the base entry gracefully
  const baseEntry = entry?.item || entry?.content || entry?.result;
  if (!baseEntry) return entry;

  const result = baseEntry.itemContent?.tweet_results?.result;
  if (!result) return entry;

  if (result.grok_analysis_button) result.grok_analysis_button = false;
  if (result.tweet?.grok_analysis_button)
    result.tweet.grok_analysis_button = false;

  if (result.legacy?.retweeted_status_result?.grok_analysis_button) {
    result.legacy.retweeted_status_result.grok_analysis_button = false;
  }

  if (result.tweet?.legacy?.retweeted_status_result?.grok_analysis_button) {
    result.tweet.legacy.retweeted_status_result.grok_analysis_button = false;
  }

  return entry;
}

function isEmpty(obj) {
  for (const prop in obj) {
    if (Object.hasOwn(obj, prop)) {
      return false;
    }
  }

  return true;
}

/**
 * Extract timelines
 * @param {object} timelineData
 * @returns
 */
function getTimelineInstructions(timelineData) {
  const root = timelineData?.data;
  if (!root || typeof root !== "object") return null;

  const queue = [{ node: root, depth: 0 }];
  const MAX_DEPTH = 6;

  while (queue.length > 0) {
    const { node, depth } = queue.shift();

    if (Array.isArray(node.instructions)) {
      const first = node.instructions[0];
      if (!first || (typeof first === "object" && ("type" in first || "__typename" in first))) {
        return node.instructions;
      }
    }

    if (depth >= MAX_DEPTH) continue;

    for (const val of Object.values(node)) {
      if (val && typeof val === "object" && !Array.isArray(val)) {
        queue.push({ node: val, depth: depth + 1 });
      }
    }
  }

  return null;
}

/**
 * Extract timeline data and solve for it.
 * @param {object} timelineData The timeline data
 * @returns
 */
function timelineExtractor(timelineData, grokSkip = false) {
  const instructions = getTimelineInstructions(timelineData);

  if (!instructions) {
    // Edge case: Empty search timeline
    if (
      timelineData?.data?.search_by_raw_query?.search_timeline &&
      isEmpty(timelineData.data.search_by_raw_query.search_timeline)
    ) {
      ulog("Cannot extract instructions at all!")
      return;
    }
    ulog("Cannot find instructions for timeline", timelineData);
    return;
  }
  // Reconstruct timeline instructions to remove promotions.

  var newInstructions = [];
  for (let instructIdx = 0; instructIdx < instructions.length; instructIdx++) {
    var instruction = instructions[instructIdx];
    if (instruction.type == "TimelineAddEntries") {
      ulog(instruction.entries);
      var cleanedEntries = instruction.entries.filter((entry) => {
        if (entry.entryId.startsWith("conversationthread-")) {
          entry.content.items = entry.content.items.filter((subEntry) => {
            const hasPromoMetadata =
              !!subEntry?.item?.itemContent?.promotedMetadata;
            const oldPromote = subEntry.entryId.includes("-promoted-tweet-");
            return hasPromoMetadata || oldPromote ? false : true;
          });
        }
        return !entry.entryId.startsWith("promoted");
      });
      instruction.entries = cleanedEntries;
    }
    newInstructions.push(instruction);
  }

  ulog("Instructions", newInstructions)

  // Extract timeline data

  var hasPushedTweets = false;

  newInstructions.forEach((instruction) => {
    // 1. Destructure for cleaner variable names
    var { __typename, type, entries, moduleEntryId, module_entry_id, moduleItems } = instruction;

    if (type === undefined) type = __typename;
    if (moduleEntryId === undefined) moduleEntryId = module_entry_id;

    ulog("InstructionType", type, __typename)
    // 2. Handle AddToModule
    if (type === "TimelineAddToModule") {
      if (moduleEntryId?.split("-").includes("grid")) {
        ulog("grid entries")
        pushTweetsBundle(moduleItems);
        hasPushedTweets = true;
      }
      return; // Stop processing this specific instruction
    }

    // 3. Handle AddEntries
    if (type === "TimelineAddEntries") {
      // Ignore if no entries
      if (!entries || entries.length === 0) return;

      const firstId = entries[0]?.entryId || entries[0]?.entry_id || "";

      // A: Profile or Search Grids
      if (
        firstId.includes("grid") && (firstId.startsWith("profile-") ||
          firstId.startsWith("search-"))
      ) {
        pushTweetsBundle(entries[0].content.items);
        hasPushedTweets = true;
        return;
      }

      // B: Blank Cursors (checks if ALL items are cursors, max 2)
      const isOnlyCursors =
        entries.length <= 2 &&
        entries.every((e) => e.entryId?.startsWith("cursor-") || e.entry_id?.startsWith("cursor-"));

      if (isOnlyCursors) {
        if (!hasPushedTweets) {
          ulog("Found blank cursor");
          tweebGlobalAdded = 0;
        }
        return; // Do nothing for blank cursors
      }

      // C: Default behavior (Push the entries)
      pushTweetsBundle(entries);
      hasPushedTweets = true;
    }
  });
}

function pushExistingTweets(objectEntries) {
  if (sessionTweetStore === undefined) {
    sessionTweetStore = {};
  }

  const seenIds = Object.keys(sessionTweetStore);
  var timelineTweets = objectEntries;
  var filteredTweetIds = Object.keys(timelineTweets).filter(
    (key) => !seenIds.includes(key),
  );
  var newTweets = {};
  for (let index = 0; index < filteredTweetIds.length; index++) {
    const tweetId = filteredTweetIds[index];
    newTweets[tweetId] = timelineTweets[tweetId];
  }
  sessionTweetStore = { ...sessionTweetStore, ...newTweets };
  // Force negative to ensure page scrolls
  tweebGlobalAdded = -1;
  ulog("[refresh]", "addedTweets", tweebGlobalAdded);
  const timer = Date.now();
  writeTweetStore(newTweets);
  ulog(
    "[refresh]",
    `Saved to store. Took: ${(Date.now() - timer) / 1000}s to complete.`,
  );
}

/**
 * Given a list of instructions, extracts and pushes tweets to the bundle.
 * @param {array} entries
 */
function pushTweetsBundle(entries) {
  if (sessionTweetStore === undefined) {
    sessionTweetStore = {};
  }

  const seenIds = Object.keys(sessionTweetStore);
  var timelineTweets = extractTweetData(entries);
  var filteredTweetIds = Object.keys(timelineTweets).filter(
    (key) => !seenIds.includes(key),
  );
  var newTweets = {};

  for (let index = 0; index < filteredTweetIds.length; index++) {
    const tweetId = filteredTweetIds[index];
    newTweets[tweetId] = timelineTweets[tweetId];
  }
  sessionTweetStore = { ...sessionTweetStore, ...newTweets };

  tweebGlobalAdded = Object.keys(newTweets).length;
  if (tweebGlobalAdded > 0) {
    triggerSnackbar(`Added ${tweebGlobalAdded} new tweets.`);
    ulog("[newPush]", "addedTweets", tweebGlobalAdded);
    const timer = Date.now();
    writeTweetStore(newTweets);
    ulog(
      "[newPush]",
      `Saved to store. Took: ${(Date.now() - timer) / 1000}s to complete.`,
    );
  }
}

function writeTweetStore(newTweets) {
  GM_setValue(`tweeb-Bundle-${Date.now()}`, JSON.stringify(newTweets));
}

function cleanupStore() {
  const tweebKeys = GM_listValues()
    .filter((m) => {
      return m.startsWith("tweeb-Bundle") || m.startsWith("tweeb-BatchBundle");
    })
    .sort();
  if (tweebKeys.length >= 10) {
    // localStorage lock so that 2 cleanup operations can't happen at the same time.
    if (GM_getValue("cleanupLock")) return;
    GM_setValue("cleanupLock", "1");
    ulog("Cleaning up bundle Storage...");
    var bigBundle = {};
    tweebKeys.forEach((tweebBundleKey) => {
      const partialBundle = JSON.parse(GM_getValue(tweebBundleKey));
      ulog(partialBundle);
      Object.keys(partialBundle).forEach((tweetKey) => {
        bigBundle[tweetKey] = partialBundle[tweetKey];
      });
      GM_deleteValue(tweebBundleKey);
    });
    GM_setValue(`tweeb-BatchBundle-${Date.now()}`, JSON.stringify(bigBundle));
    GM_deleteValue("cleanupLock");
  }
}

function debugStorage() {
  ulog(
    "List of bundles in storage are:",
    GM_listValues()
      .filter((m) => {
        return (
          m.startsWith("tweeb-Bundle") || m.startsWith("tweeb-BatchBundle")
        );
      })
      .sort(),
  );
}

function wipeTweebStore() {
  const tweebKeys = GM_listValues()
    .filter((m) => {
      return m.startsWith("tweeb-Bundle") || m.startsWith("tweeb-BatchBundle");
    })
    .sort();
  tweebKeys.forEach((tweebBundleKey) => {
    GM_deleteValue(tweebBundleKey);
  });
}

function getAllTweebStore() {
  cleanupStore(); // Probably fine to execute cleanup storage here since you only download your archive ever so frequently.

  var bigBundle = {};
  // Sort by time
  const tweebKeys = GM_listValues()
    .filter((m) => {
      return m.startsWith("tweeb-Bundle") || m.startsWith("tweeb-BatchBundle");
    })
    .sort();
  // ulog(tweebKeys);
  tweebKeys.forEach((tweebBundleKey) => {
    const partialBundle = JSON.parse(GM_getValue(tweebBundleKey));
    // ulog(partialBundle);
    Object.keys(partialBundle).forEach((tweetKey) => {
      bigBundle[tweetKey] = partialBundle[tweetKey];
    });
  });
  return bigBundle;
}

function smuggleTweetResults(tweet_result) {
  let trueResult = null;
  if (tweet_result?.result?.tweet) {
    trueResult = tweet_result?.result?.tweet;
  } else {
    trueResult = tweet_result?.result;
  }
  if (trueResult == undefined || trueResult == null) {
    return null;
  }

  if (tweet_result.post_image_description) {
    trueResult._tweeb = {};
    trueResult._tweeb.media_description = tweet_result.post_image_description;
  }
  return trueResult;
}

/**
 * Finds and extracts the proper root for the tweet object.
 * @param {object} entryItem potential tweet entry from the timeline
 * @returns null if not a tweet, else the tweet object
 */
function getRealTweetObject(entryItem) {
  const entryId = entryItem?.entryId || entryItem?.entry_id || "";

  if (
    entryId.startsWith("tweet-") ||
    entryId.startsWith("profile-grid-") ||
    entryId.startsWith("profile-photo-grid-") ||
    entryId.startsWith("profile-video-grid-") ||
    entryId.startsWith("search-grid-")
  ) {
    const baseEntry = entryItem.item || entryItem.content;
    return smuggleTweetResults(baseEntry?.itemContent?.tweet_results || baseEntry?.content?.tweet_results);
  }

  if (entryId.includes("-tweet-")) {
    return smuggleTweetResults(entryItem.item?.itemContent?.tweet_results || entryItem.item?.content?.tweet_results);
  }

  if (entryItem.result?.__typename?.startsWith("Tweet")) {
    return smuggleTweetResults(entryItem);
  }

  return null;
}

/**
 * Flattens entries of instructions (mixed conversations and regular tweets) into 1 single flat array of tweets
 * @param {array} instructionEntries list of entries from the timeline
 * @returns flattened array for tweets
 */
function flattenTweetDetail(instructionEntries) {
  if (!Array.isArray(instructionEntries)) return [];

  return instructionEntries.flatMap((entry) => {
    const id = entry?.entryId || entry?.entry_id || "";

    // Identify container modules (threads, related tweets, etc.)
    // It must contain "conversation" or "relatedtweets", but CANNOT contain "-tweet-"
    const isContainer =
      (id.includes("conversation") || id.includes("relatedtweets")) &&
      !id.includes("-tweet-");

    if (isContainer && (entry?.content?.items || entry?.module_items)) {
      // Recurse and flatten the sub-items
      return flattenTweetDetail(entry?.content?.items || entry?.module_items);
    }

    // If it's a standard tweet, a leaf-node inside a thread, or a cursor, just return it
    return entry;
  });
}

/**
 * Solves a user object from Twitter/X GraphQL responses.
 * @param {object} coreResult userCoreResult
 * @returns object
 */
function solveUserObject(coreResult) {
  // finally they fully migrated legacy out as of 31/07/26
  const legacy = coreResult.legacy || {};
  const core = coreResult.core;

  // --- Bio & URL Resolution ---
  let fullBioText = legacy?.description || coreResult?.profile_bio?.description || "";
  legacy?.entities?.description?.urls?.forEach((url) => {
    fullBioText = fullBioText.replace(url.url, url.expanded_url);
  });

  coreResult?.profile_bio?.description?.entities?.description?.urls?.forEach((url) => {
    fullBioText = fullBioText.replace(url.url, url.expanded_url);
  });

  // Main Profile Website Link (Resolving the t.co shortlink)
  let websiteUrl = legacy?.url || coreResult?.website?.url || null;
  if (legacy?.entities?.url?.urls?.length > 0) {
    websiteUrl = legacy?.entities.url.urls[0].expanded_url || websiteUrl;
  }

  if (coreResult?.profile_bio?.entities?.url?.urls?.length > 0) {
    websiteUrl = coreResult?.profile_bio?.entities?.url?.urls[0].expanded_url || websiteUrl;
  }

  // Prefer core data, fallback to legacy
  const handle = core?.screen_name || legacy?.screen_name;
  const display_name = core?.name || legacy?.name;
  const createdStr = core?.created_at || legacy?.created_at;

  if (!handle) {
    alert(
      "[Tweeb.user.js] User object appears to be invalidated. Report this to GitHub.",
    );
  }

  // --- Image Handling ---
  // Twitter serves avatars with "_normal" (48x48). We can strip it to get the original high-res image.
  let avatarUrl =
    coreResult.avatar?.image_url || legacy?.profile_image_url_https || null;
  let avatarHighRes = avatarUrl ? avatarUrl.replace("_normal", "") : null;

  // --- Professional Data Extraction ---
  let professionalCategory = null;
  let professionalType = null;
  if (coreResult.professional) {
    professionalType = coreResult.professional.professional_type;
    const catArray = coreResult.professional.category;
    if (catArray && catArray.length > 0) {
      professionalCategory = catArray[0].name; // e.g., "Media & News Company"
    }
  }

  return {
    id: coreResult.rest_id,
    display_name: display_name,
    handle: handle,
    location: coreResult.location?.location || legacy?.location || null,
    created: createdStr ? Date.parse(createdStr) / 1000 : null,
    bio: fullBioText,
    website: websiteUrl,
    avatar: avatarHighRes || avatarUrl,
    banner: coreResult?.banner?.image_url || legacy?.profile_banner_url || null,
    professional_type: professionalType,
    professional_category: professionalCategory,
    pinned: coreResult?.pinned_items?.tweet_ids_str || legacy?.pinned_tweet_ids_str || [],

    locked: !!(coreResult.privacy?.protected || legacy?.protected),
    graduation: !!coreResult.has_graduated_access,

    blue: {
      has: !!coreResult.is_blue_verified,
      legacy: !!(coreResult.verification?.verified || legacy?.verified),
      hidden: !!coreResult.has_hidden_subscriptions_on_profile,
    },

    counts: {
      followers: coreResult?.relationship_counts?.followers || legacy.followers_count || -1,
      posts: coreResult?.tweet_counts?.tweets || legacy.statuses_count || -1,
      likes: legacy?.favourites_count || -1,
      media: coreResult?.tweet_counts?.media_tweets || legacy?.media_count || -1,
      listed: legacy?.listed_count ?? 0, // Not supported / found in core result.
      follows: {
        fast: legacy?.fast_followers_count ?? 0,
        slow: legacy?.normal_followers_count ?? -1,
        friends: coreResult?.relationship_counts?.following || legacy?.friends_count || -1, // "Friends" is Twitter's internal name for "Following"
      },
    },
  };
}

function extractMediaInfo(extEntity) {
  // Array.isArray(extEntity)
  ulog("extEntity @ extractMediaInfo", extEntity)
  var arrayEntities = []
  if (extEntity?.media) {
    arrayEntities = extEntity?.media
  }
  else if (Array.isArray(extEntity)) arrayEntities = extEntity;
  if (!arrayEntities) return [];

  return arrayEntities
    .map((mediaItem) => {
      if (mediaItem.type === "photo") {
        const mediaFinal = {
          type: mediaItem.type,
          url: mediaItem.media_url_https + "?name=orig",
          alt: mediaItem.ext_alt_text || null,
          size: {
            orig: [
              mediaItem.original_info?.width,
              mediaItem.original_info?.height,
            ],
            large: [
              mediaItem.sizes?.large?.width,
              mediaItem.sizes?.large?.height,
            ],
          },
        };

        if (mediaItem.features?.all?.tags) {
          mediaFinal.tags = mediaItem.features.all.tags.map((tag) =>
            tag.type === "user"
              ? {
                id: tag.user_id,
                display_name: tag.name,
                handle: tag.screen_name,
                type: tag.type,
              }
              : tag,
          );
        }
        return mediaFinal;
      }

      if (mediaItem.type === "video" || mediaItem.type === "animated_gif") {
        const variants = mediaItem.video_info?.variants || [];
        // Find variant with highest bitrate
        const bestVariant = variants.reduce((prev, current) => {
          return prev.bitrate > (current.bitrate || 0) ? prev : current;
        }, variants[0]);

        return {
          type: "video",
          url: bestVariant?.url,
        };
      }

      ulog("Media type", mediaItem.type, "not known.", mediaItem);
      return null;
    })
    .filter(Boolean); // removes nulls if unrecognized type
}

/**
 * Solves a tweetEntry/Object.
 * @param {object} tweetItem The tweet Object. Could be almost any type.
 * @returns null if no tweetObject is found, a object if a simplified tweet object can be constructed
 */
function solveTweet(tweetItem) {
  let tweetObject = getRealTweetObject(tweetItem);
  if (!tweetObject) return null;

  if (tweetObject.tweet) {
    tweetObject = tweetObject.tweet;
  }

  if (tweetObject.__typename?.includes("Tombstone")) return null;

  const tweetContent = tweetObject.legacy;

  if (!tweetContent) {
    if (tweetObject.rest_id) {
      return {
        id: tweetObject.rest_id,
        text: "[Tweet/Quote Unavailable or Restricted]",
        missing: true,
      };
    }
    return null;
  }

  if (
    tweetContent.retweeted_status_result ||
    tweetContent.retweeted_status_results ||
    tweetObject.retweeted_status_results ||
    tweetObject.retweeted_status_result
  ) {
    const rtNode =
      tweetObject.retweeted_status_result ||
      tweetObject.retweeted_status_results ||
      tweetContent.retweeted_status_results ||
      tweetContent.retweeted_status_result;
    return solveTweet(rtNode) || null;
  }

  const mediaEntities = tweetContent.extended_entities || tweetObject.media_entities2 || [];

  // --- Text & Entity Extraction ---
  let fullText = "";
  let rawHashtags = [];
  let rawMentions = [];

  if (tweetObject.note_tweet?.note_tweet_results?.result) {
    const noteResults = tweetObject.note_tweet.note_tweet_results.result;
    fullText = noteResults.text || "";

    // Note Tweets (Long form) have their own entity set
    noteResults.entity_set?.urls?.forEach((url) => {
      fullText = fullText.replace(url.url, url.expanded_url);
    });
    rawHashtags = noteResults.entity_set?.hashtags || [];
    rawMentions = noteResults.entity_set?.user_mentions || [];
  } else {
    fullText = tweetContent.full_text || tweetObject.details?.full_text || null;
    if (!fullText) { ulog("No full_text found for", tweetContent.id_str || tweetObject.rest_id, "This might be normal."); return null; }

    // Legacy handling
    tweetContent.entities?.urls?.forEach((url) => {
      fullText = fullText.replace(url.url, url.expanded_url);
    });
    tweetContent.entities?.media?.forEach((media) => {
      fullText = fullText.replace(media.url, "");
    });

    // Modern graphql crappy handling


    tweetObject?.url_entities?.forEach((url) => {
      fullText = fullText.replace(url.url, url.expanded_url);
    });

    rawHashtags = tweetContent.entities?.hashtags || tweetObject.details?.hashtag_entities || [];
    rawMentions = tweetContent.entities?.user_mentions || [];
  }
  fullText = fullText.trim();
  // Stupid media handling. because twitter couldn't be bothered with putting a t.co/<ID> in their new model for the "it has media" thing.
  const fTextSplit = fullText.split(" ")
  if (fTextSplit[fTextSplit.length - 1].startsWith("https") && fTextSplit[fTextSplit.length - 1].includes("//t.co/") && mediaEntities) {
    fTextSplit.pop()
    fullText = fTextSplit.join(" ")
  }

  // Clean up hashtags and mentions into simple arrays
  const hashtags = rawHashtags.map((h) => h.text);
  const mentions = rawMentions.map((m) => ({
    id: m.id_str,
    handle: m.screen_name,
    name: m.name,
  }));

  // --- Quote Extraction ---
  let solvedQuote = null;
  const rawQuote =
    tweetObject.quoted_status_result ||
    tweetObject.quoted_tweet_results ||
    tweetContent.quoted_status_result ||
    tweetObject.nested_quoted_tweet_results ||
    tweetObject.quotedRefResult;
  if (rawQuote) solvedQuote = solveTweet(rawQuote);

  if (!solvedQuote && tweetContent.quoted_status_id_str) {
    solvedQuote = {
      id: tweetContent.quoted_status_id_str,
      text: "[Quote Unavailable]",
      missing: true,
    };
  }

  // --- Views ---
  let viewCount = 0;
  if (tweetObject.views && tweetObject.views.count) {
    viewCount = parseInt(tweetObject.views.count, 10);
  }

  // --- Source Tag Cleaner (Turns "<a href...>Twitter for Android</a>" into "Twitter for Android") ---
  let sourceApp = tweetObject.source || tweetContent.source || "";
  const sourceMatch = sourceApp.match(/>([^<]+)</);
  if (sourceMatch) sourceApp = sourceMatch[1];
  const solvedUser = solveUserObject(tweetObject.core?.user_results?.result)
  // --- Construct Standard Output ---
  const simpleTweet = {
    id: tweetContent.id_str || tweetObject.rest_id,
    conversation_id: tweetContent.conversation_id_str || tweetContent.id_str, // Critical for threads
    text: fullText,
    user: solvedUser,
    media: extractMediaInfo(mediaEntities),
    created: tweetContent.created_at
      ? Date.parse(tweetContent.created_at) / 1000
      : null,

    // New Public Metadata
    lang: tweetContent.lang || "unknown",
    source: sourceApp || "unknown",
    sensitive: tweetContent.possibly_sensitive || false,
    edited: tweetObject.edit_control?.edit_tweet_ids?.length > 1,

    // Extracted Entities
    hashtags: hashtags,
    mentions: mentions,

    counts: {
      reply: tweetContent.reply_count || tweetObject.counts?.reply_count || 0,
      like: tweetContent.favorite_count || tweetObject.counts?.favorite_count || 0,
      retweet: tweetContent.retweet_count || tweetObject.counts?.retweet_count || 0,
      quote: tweetContent.quote_count || tweetObject.counts?.quote_count || 0,
      bookmarked: tweetContent.bookmark_count || tweetObject.counts?.bookmark_count || 0,
      views: viewCount,
    },

    quote: solvedQuote,

    // Enhanced Reply Info
    reply: tweetContent.in_reply_to_status_id_str
      ? {
        to_tweet_id: tweetContent.in_reply_to_status_id_str,
        to_user_id: tweetContent.in_reply_to_user_id_str,
        to_handle: tweetContent.in_reply_to_screen_name,
      }
      : null,
  };

  if (tweetObject.post_image_description) {
    simpleTweet.media_image_description = tweetObject.post_image_description;
  }

  ulog("simpleTweet", simpleTweet, tweetContent, tweetObject)

  return simpleTweet;
}

function extractTweetData(entries) {
  var allTweetsWithMedia = {};

  var flattenEntries = flattenTweetDetail(entries);
  ulog("flattenEntries", flattenEntries);

  flattenEntries.forEach((tweetItem) => {
    var simpleTweet = solveTweet(tweetItem);
    if (simpleTweet) {
      allTweetsWithMedia[simpleTweet.id] = simpleTweet;
    }
  });

  return allTweetsWithMedia;
}

function isParsable(u) {

  const string = u;

  return (
    string.includes("/graphql/") &&
    (string.endsWith("TweetDetail") ||
      string.endsWith("UserMedia") ||
      string.endsWith("Timeline") ||
      string.endsWith("TimelineQuery") ||
      string.endsWith("TimelineById") ||
      string.endsWith("UserTweets") ||
      string.endsWith("ProfileFilter") ||
      string.endsWith("AndReplies"))
  );
}

/*
  Xhook: Via regular twitter.
*/

function getHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  return headers[name.toLowerCase()] ?? headers[name] ?? null;
}

function handleRateLimit(response) {
  const reset = Number(getHeader(response.headers, "x-rate-limit-reset"));
  const remaining = getHeader(response.headers, "x-rate-limit-remaining");
  const msLeft = reset ? Math.max(0, (reset - Date.now() / 1000) * 1000) : 0;

  alert(
    `[Tweeb.user.js] Rate limit exceeded.\nLimits will refresh in: ${
      msLeft ? humanizeDuration(msLeft, { round: true }) : "unknown"
    }`,
  );
  ulog(
    "Rate limits",
    remaining,
    "Bucket Refilled @ ",
    reset ? new Date(reset * 1000) : "unknown",
  );
}

function xhook_after(request, response) {
  if (!request?.url || !response || response instanceof Error) return;

  let u;
  try {
    u = new URL(request.url, location.origin);
  } catch {
    return;
  }

  if (!isParsable(u.pathname)) return;

  if (response.status === 429) {
    handleRateLimit(response);
    return;
  }

  // 1. Fetch API (New X UI): clone & read async so the original Response stays untouched
  if (typeof response.clone === "function") {
    response
      .clone()
      .text()
      .then((str) => {
        if (!str) return;
        const hometimeline = JSON.parse(str);
        timelineExtractor(hometimeline);
      })
      .catch((error) => ulog("Error (fetch)", error));
    return;
  }

  // 2. XMLHttpRequest (Old X UI): read & update synchronously before xhook emits readyState 4
  const str = typeof response.text === "string" ? response.text : null;
  if (!str) return;

  try {
    const hometimeline = JSON.parse(str);
    timelineExtractor(hometimeline);
    const modified = JSON.stringify(hometimeline);
    response.text = modified;
    response.data = modified;
  } catch (error) {
    ulog("Error (xhr)", error);
  }
}

// Used to capture space media ids.
SessionSpaceCache = {};

function download_space(spaceId) {
  if (spaceId in Object.keys(SessionSpaceCache)) {
    const spaceMeta = SessionSpaceCache[spaceId];
    fetch(
      `https://x.com/i/api/1.1/live_video_stream/status/${spaceMeta.metadata.media_key}`,
    );
  }
}

function hook_regular_twitter() {
  xhook.after(xhook_after);
  xhook.before(function (request) {
    const u = new URL(request.url);
    if (
      request.url &&
      (u.pathname.endsWith("client_event.json") ||
        u.pathname.endsWith("error_log.json") ||
        u.pathname.endsWith("/update_subscriptions") ||
        u.pathname.includes("/measurement/") ||
        u.pathname.includes("/live_pipeline/events") ||
        u.pathname.endsWith("user_flow.json") ||
        u.pathname.endsWith("ces/p2") ||
        // Creepy...
        u.pathname.endsWith("2/grok/search.json"))
    ) {
      return new Response(`{}`);
    } else if (
      scrollData[0] &&
      (u.hostname == "pbs.twimg.com" || u.hostname == "video.twimg.com")
    )
      return new Response();
    else if (request.url && isParsable(u.pathname)) {
      var bodyModKind = null;
      var vars = {}
      var container = null;
      if (u.searchParams.get("variables")) {
        bodyModKind = "searchParams";
        // ulog("[searchParams] Modify Params...");
        var vars = JSON.parse(decodeURI(u.searchParams.get("variables")));
      }
      else if (request.body) {
        bodyModKind = "body";
        // ulog("[searchParams] Modify body...");
        container = JSON.parse(request.body);
        var vars = container["variables"] || {};
      }
      if (bodyModKind !== null && vars) {
        if (vars && "count" in vars && vars["count"] <= 20) {
          vars["count"] = 20;
          if (u.pathname.endsWith("UserMedia") || u.pathname.endsWith("UserPhotoTimeline") || u.pathname.endsWith("HomeTimeline") || u.pathname.endsWith("HomeLatestTimeline")) {
            // Apparently count can be larger.
            vars["count"] = 100;
          } else if (u.pathname.endsWith("SearchTimeline") && vars["product"] == "Media") {
            vars["count"] = 40;
          }
        }
        if (vars && "includePromotedContent" in vars) {
          vars["includePromotedContent"] = false;
        }

        if (vars && "controller_data" in vars) {
          vars["controller_data"] = "";
        }
        if (vars && "referrer" in vars) {
          vars["referrer"] = "";
        }

        switch (bodyModKind) {
          case "searchParams":
            u.searchParams.set("variables", JSON.stringify(vars));
            request.url = u.toString();
            break;
          case "body":
            container.variables = vars
            request.body = JSON.stringify(container)
            break;
        }
      }


    }
  });

  setupTweebUI();
}

/*
  >: Floating Shadow DOM UI + Snackbar
*/

let tweebUI = null;
let pendingSnackbar = null;
let GsnackhideTimeout = null;

function triggerSnackbar(text) {
  if (!tweebUI?.snack) {
    pendingSnackbar = text;
    return;
  }
  const el = tweebUI.snack;
  el.textContent = text;
  el.classList.add("show");
  if (GsnackhideTimeout) clearTimeout(GsnackhideTimeout);
  GsnackhideTimeout = setTimeout(() => {
    el.classList.remove("show");
    GsnackhideTimeout = null;
  }, 3000);
  tweebUI.sync();
}

function setupTweebUI() {
  if (tweebUI) return;

  const mount = () => {
    if (tweebUI || !document.body) return;

    const host = document.createElement("div");
    host.id = "tweeb-ui-host";
    host.style.cssText =
      "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";

    const shadow = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      }
      * { box-sizing: border-box; }

      .wrap {
        position: fixed;
        right: 18px;
        bottom: 18px;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 8px;
        pointer-events: none;
        user-select: none;
      }

      .snack {
        pointer-events: none;
        max-width: 280px;
        padding: 8px 12px;
        border-radius: 10px;
        background: rgba(22, 24, 28, 0.96);
        border: 1px solid rgba(139, 223, 254, 0.35);
        color: #e7e9ea;
        font-size: 12.5px;
        line-height: 1.35;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
        opacity: 0;
        transform: translateY(6px);
        transition: opacity 0.18s ease, transform 0.18s ease;
      }
      .snack.show {
        opacity: 1;
        transform: translateY(0);
      }

      .pill {
        pointer-events: auto;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 8px 13px;
        border-radius: 999px;
        background: rgba(15, 20, 25, 0.92);
        backdrop-filter: blur(10px);
        border: 1px solid #2f3336;
        color: #e7e9ea;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
        transition: border-color 0.15s, background 0.15s;
      }
      .pill:hover {
        border-color: #8bdffe;
        background: rgba(22, 24, 28, 0.98);
      }

      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #8bdffe;
        flex-shrink: 0;
      }
      .dot.scrolling {
        background: #00ba7c;
        box-shadow: 0 0 0 0 rgba(0, 186, 124, 0.7);
        animation: pulse 1.4s infinite;
      }
      @keyframes pulse {
        0%   { box-shadow: 0 0 0 0 rgba(0, 186, 124, 0.7); }
        70%  { box-shadow: 0 0 0 7px rgba(0, 186, 124, 0); }
        100% { box-shadow: 0 0 0 0 rgba(0, 186, 124, 0); }
      }

      .badge {
        padding: 1px 7px;
        border-radius: 999px;
        background: rgba(139, 223, 254, 0.14);
        color: #8bdffe;
        font-size: 11.5px;
        font-variant-numeric: tabular-nums;
      }

      .panel {
        pointer-events: auto;
        width: 232px;
        border-radius: 14px;
        background: rgba(15, 20, 25, 0.94);
        backdrop-filter: blur(12px);
        border: 1px solid #2f3336;
        color: #e7e9ea;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
        overflow: hidden;
      }

      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 12px;
        border-bottom: 1px solid #2f3336;
        cursor: grab;
      }
      .header:active { cursor: grabbing; }

      .title {
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 13px;
        font-weight: 700;
        color: #8bdffe;
      }

      .min-btn {
        all: unset;
        width: 24px;
        height: 24px;
        border-radius: 6px;
        display: grid;
        place-items: center;
        color: #71767b;
        font-size: 16px;
        cursor: pointer;
      }
      .min-btn:hover {
        background: rgba(255, 255, 255, 0.08);
        color: #e7e9ea;
      }

      .stats {
        display: flex;
        justify-content: space-between;
        padding: 7px 12px;
        font-size: 11.5px;
        color: #8b98a5;
        border-bottom: 1px solid rgba(47, 51, 54, 0.65);
        font-variant-numeric: tabular-nums;
      }
      .stats strong { color: #e7e9ea; font-weight: 600; }

      .actions {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 10px;
      }

      .row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
      }

      .btn {
        all: unset;
        box-sizing: border-box;
        width: 100%;
        padding: 8px 10px;
        border-radius: 8px;
        background: #1d2228;
        border: 1px solid #2f3336;
        color: #e7e9ea;
        font-size: 12px;
        font-weight: 600;
        text-align: center;
        cursor: pointer;
        transition: background 0.14s, border-color 0.14s, color 0.14s;
      }
      .btn:hover {
        background: #272d35;
        border-color: #4a5158;
      }
      .btn:active { transform: scale(0.98); }

      .btn.primary {
        background: rgba(139, 223, 254, 0.14);
        border-color: rgba(139, 223, 254, 0.35);
        color: #8bdffe;
      }
      .btn.primary:hover {
        background: rgba(139, 223, 254, 0.24);
      }

      .btn.active {
        background: rgba(0, 186, 124, 0.18);
        border-color: rgba(0, 186, 124, 0.55);
        color: #00ba7c;
      }

      .btn.danger {
        color: #f4212e;
        background: rgba(244, 33, 46, 0.08);
        border-color: rgba(244, 33, 46, 0.25);
      }
      .btn.danger:hover {
        background: rgba(244, 33, 46, 0.18);
        border-color: rgba(244, 33, 46, 0.5);
      }

      .hidden { display: none !important; }
    `;

    const wrap = document.createElement("div");
    wrap.className = "wrap";
    wrap.innerHTML = `
      <div class="snack" id="snack"></div>

      <button class="pill" id="pill" title="Open Tweeb">
        <span class="dot" id="pillDot"></span>
        <span>Tweeb</span>
        <span class="badge" id="pillCount">0</span>
      </button>

      <div class="panel hidden" id="panel">
        <div class="header" id="dragHandle">
          <div class="title">
            <span class="dot" id="panelDot"></span>
            <span>Tweeb</span>
          </div>
          <button class="min-btn" id="minBtn" title="Minimize">−</button>
        </div>

        <div class="stats">
          <span>Tweets: <strong id="statTweets">0</strong></span>
          <span>Media: <strong id="statMedia">0</strong></span>
        </div>

        <div class="actions">
          <div class="row">
            <button class="btn primary" id="tweebDL">DL Session</button>
            <button class="btn" id="tweebArchive">DL Archive</button>
          </div>
          <div class="row">
            <button class="btn" id="tweebScroll">Auto Scroll</button>
            <button class="btn" id="tweebScrollRef">Scroll [Ref]</button>
          </div>
          <button class="btn danger" id="tweebWipe">Wipe Session &amp; Archive</button>
        </div>
      </div>
    `;

    shadow.appendChild(style);
    shadow.appendChild(wrap);
    document.body.appendChild(host);

    const $ = (id) => shadow.getElementById(id);
    const pill = $("pill");
    const panel = $("panel");
    const snack = $("snack");
    const pillDot = $("pillDot");
    const panelDot = $("panelDot");
    const pillCount = $("pillCount");
    const statTweets = $("statTweets");
    const statMedia = $("statMedia");
    const btnScroll = $("tweebScroll");

    // Restore collapsed state & saved position
    let collapsed = GM_getValue("tweeb_ui_collapsed", true);
    const savedPos = GM_getValue("tweeb_ui_pos", null);
    if (savedPos && typeof savedPos.right === "number" && typeof savedPos.bottom === "number") {
      wrap.style.right = `${Math.max(8, Math.min(savedPos.right, window.innerWidth - 120))}px`;
      wrap.style.bottom = `${Math.max(8, Math.min(savedPos.bottom, window.innerHeight - 60))}px`;
    }

    function applyCollapsed() {
      pill.classList.toggle("hidden", !collapsed);
      panel.classList.toggle("hidden", collapsed);
    }
    applyCollapsed();

    function setCollapsed(next) {
      collapsed = next;
      GM_setValue("tweeb_ui_collapsed", collapsed);
      applyCollapsed();
    }

    // Drag support for both the panel header and the collapsed pill
    function makeDraggable(handle, onClickIfNotDragged) {
      let dragging = false;
      let moved = false;
      let startX = 0, startY = 0, origRight = 18, origBottom = 18;

      handle.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || e.target.closest("#minBtn")) return;
        dragging = true;
        moved = false;
        startX = e.clientX;
        startY = e.clientY;
        const rect = wrap.getBoundingClientRect();
        origRight = window.innerWidth - rect.right;
        origBottom = window.innerHeight - rect.bottom;
        handle.setPointerCapture(e.pointerId);
      });

      handle.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!moved && Math.hypot(dx, dy) > 5) moved = true;
        if (!moved) return;

        const rect = wrap.getBoundingClientRect();
        const maxRight = Math.max(8, window.innerWidth - rect.width - 8);
        const maxBottom = Math.max(8, window.innerHeight - rect.height - 8);
        const r = Math.min(maxRight, Math.max(8, origRight - dx));
        const b = Math.min(maxBottom, Math.max(8, origBottom - dy));
        wrap.style.right = `${r}px`;
        wrap.style.bottom = `${b}px`;
      });

      handle.addEventListener("pointerup", (e) => {
        if (!dragging) return;
        dragging = false;
        handle.releasePointerCapture(e.pointerId);
        if (moved) {
          const rect = wrap.getBoundingClientRect();
          GM_setValue("tweeb_ui_pos", {
            right: Math.round(window.innerWidth - rect.right),
            bottom: Math.round(window.innerHeight - rect.bottom),
          });
        } else if (onClickIfNotDragged) {
          onClickIfNotDragged();
        }
      });
    }

    makeDraggable(pill, () => setCollapsed(false));
    makeDraggable($("dragHandle"));
    $("minBtn").addEventListener("click", () => setCollapsed(true));

    // Wire up buttons to existing functions
    $("tweebDL").addEventListener("click", () => unsafeWindow.TweebDownload());
    $("tweebArchive").addEventListener("click", () => unsafeWindow.TweebArchive());
    $("tweebWipe").addEventListener("click", () => {
      unsafeWindow.TweebWipeArchive();
      sync();
    });
    btnScroll.addEventListener("click", () => {
      unsafeWindow.TweebScroll();
      sync();
    });
    $("tweebScrollRef").addEventListener("click", () => {
      unsafeWindow.TweebScrollWRef();
      sync();
    });

    // Lightweight UI state sync (only touches DOM when values change)
    let lastTweets = -1;
    let lastMedia = -1;
    let lastScrolling = null;

    function sync() {
      // Re-attach if X's hydration ever replaces/clears body children
      if (!host.isConnected && document.body) {
        document.body.appendChild(host);
      }

      const tweets = sessionTweetStore ? Object.values(sessionTweetStore) : [];
      const tCount = tweets.length;
      const mCount = tweets.reduce((acc, t) => acc + (t?.media?.length || 0), 0);
      const isScrolling = Boolean(scrollData?.[0]);

      if (tCount !== lastTweets) {
        lastTweets = tCount;
        pillCount.textContent = String(tCount);
        statTweets.textContent = String(tCount);
      }
      if (mCount !== lastMedia) {
        lastMedia = mCount;
        statMedia.textContent = String(mCount);
      }
      if (isScrolling !== lastScrolling) {
        lastScrolling = isScrolling;
        pillDot.classList.toggle("scrolling", isScrolling);
        panelDot.classList.toggle("scrolling", isScrolling);
        btnScroll.classList.toggle("active", isScrolling);
        btnScroll.textContent = isScrolling ? "Stop Scroll" : "Auto Scroll";
      }
    }

    tweebUI = { host, shadow, snack, sync };
    sync();
    setInterval(sync, 500);

    // Flush any snackbar triggered during document-start SSR hydration
    if (pendingSnackbar) {
      const msg = pendingSnackbar;
      pendingSnackbar = null;
      triggerSnackbar(msg);
    }
  };

  if (document.body) {
    mount();
  } else {
    document.addEventListener("DOMContentLoaded", mount, { once: true });
  }
}

/*
  Main functions.
*/

/**
 * Counts the total media present within the archive storage.
 * @param null
 * @returns null
 */
function TweebCountMedia() {
  var totalMedia = 0;
  Object.keys(sessionTweetStore).forEach((tweetKey) => {
    if (sessionTweetStore[tweetKey].media)
      totalMedia += sessionTweetStore[tweetKey].media.length;
  });
  ulog("Media Items:", totalMedia);
}

/**
 * Scrolls the timeline with a reference file provided to stop at.
 * @param null
 * @returns null
 */
function TweebScrollWithReference() {
  var input = document.createElement("input");
  input.type = "file";
  input.accept = ".json";
  let imageCheckInterval;

  function startImageCheck(tweets) {
    if (!tweets) {
      console.warn("No images provided.");
      return;
    }
    DoomScroller(); //start doomscroller
    previousImageCount = Object.keys(tweets).length;
    imageCheckInterval = setInterval(() => {
      if (!sessionTweetStore) {
        console.warn("sessionTweetStore is not defined yet.");
        return;
      }
      if (tweebGlobalAdded === 0) {
        console.log("No new images detected. Stopping.");
        clearInterval(scrollData[0]); // Stop DoomScroller
        clearInterval(imageCheckInterval);
        scrollData[0] = null;
        triggerSnackbar("Scroll Finished.");
      }
    }, 500); // Check every 500ms
  }

  input.onchange = (e) => {
    var file = e.target.files[0];
    var reader = new FileReader();
    reader.readAsText(file, "UTF-8");

    reader.onload = (readerEvent) => {
      var content = readerEvent.target.result;
      var includedTweebs;

      try {
        includedTweebs = JSON.parse(content);
      } catch (error) {
        console.error("Error parsing JSON file:", error);
        return;
      }
      // if (!window.TweebImages) {
      //   window.TweebImages = {};
      // }
      pushExistingTweets(includedTweebs);
      ulog(`Added ${tweebGlobalAdded} Inital medias`);
      startImageCheck(sessionTweetStore);
    };
  };

  input.click();
}

/**
 * Downloads current Session to a json file
 * @param null
 * @returns null
 */
function TweebDownload() {
  var currentURL = new URL(document.URL);
  var currentPage = currentURL.pathname;
  // ulog(currentPage);
  if (currentPage == "/home") {
    currentPage = currentPage.substring(1);
    currentPage = `${currentPage}.json`;
  } else if (
    currentPage.includes("/media") ||
    currentPage.includes("/with_replies")
  ) {
    var fragement = currentPage.split("/");
    currentPage = `${fragement[fragement.length - 1]}.json`;
  } else if (currentPage.includes("/search")) {
    var searchParam = currentURL.searchParams.get("q");
    currentPage = `${searchParam}.json`;
  } else {
    currentPage = currentPage.substring(1);
    currentPage = `${currentPage}.json`;
  }
  saveData(sessionTweetStore, currentPage);
}

function TweebDownloadArchive() {
  triggerSnackbar("Getting all archived tweets. This can take some time...");
  // ulog("Getting all archived tweets. This can take some time...");
  saveData(
    getAllTweebStore(),
    `TweetUserScriptArchive-${Math.floor(Date.now() / 1000)}.json`,
  );
}

function TweebWipeArchive() {
  if (
    confirm(
      "Delete *ALL* your saved tweets?\nThis is not reversible!\n(Includes current session and previously archived!)",
    )
  ) {
    sessionTweetStore = {};
    wipeTweebStore();
    alert("Wiped All stored tweets!");
  }
}

var scrollData = [null, 20, 0, 0, 0];

function alternativeOldTwitterScrollLoop() {
  ulog("Scrolling Timeline...");
  var loadMoreElement = document.querySelector("#load-more");
  if (loadMoreElement) {
    // XXX: Not very localizable.
    if (loadMoreElement.innerHTML.toLowerCase() == "load more") {
      loadMoreElement.click();
    }
  }
  if (tweebGlobalAdded == 0) {
    triggerSnackbar("Scroll Finished. No more new tweets detected.");
    // alert("Scroll Finished. No more new tweets detected.");
    clearInterval(scrollData[0]);
    scrollData[0] = null;
    scrollData[3] = 0;
  }
}

var hasEverSeenModernTwitterProgressBar = false;

const timelineSelector = [
  'div[aria-label~="Timeline:" i] > div > div:nth-last-child(1)',
  'div[aria-label~="タイムライン:" i] > div > div:nth-last-child(1)',
].join(", ");

const timelineSelectorAlt = [
  'div[aria-label~="Timeline:" i] > div > div',
  'div[aria-label~="タイムライン:" i] > div > div',
].join(", ");

function scrollLoop() {
  ulog("Scrolling Timeline...");
  var originalTimeline = document.querySelector(timelineSelector);
  if (originalTimeline !== null) {
    document.querySelectorAll(timelineSelectorAlt).style = "width:0%;";
    // Solve the min-height
    var minHeight = originalTimeline.parentElement.style["min-height"];
    minHeight = parseInt(minHeight.substr(0, minHeight.length - 2));
    unsafeWindow.scrollTo(0, minHeight + 10 * 1000);
  } else {
    originalTimeline = document
      .querySelector("#timeline > div:nth-last-child(1)")
      .scrollIntoViewIfNeeded();
  }
  if (tweebGlobalAdded == 0) {
    triggerSnackbar("Scroll Finished. No more new tweets detected.");
    // alert("Scroll Finished. No more new tweets detected.");
    clearInterval(scrollData[0]);
    scrollData[0] = null;
    scrollData[3] = 0;
  }

  let isLastElementProgess = originalTimeline.querySelector(
    'div:nth-last-child(1) div[role*="progressbar"]',
  )
    ? true
    : false;
  if (isLastElementProgess && !hasEverSeenModernTwitterProgressBar) {
    ulog(
      "Seen modern progress bar for the first time. Using alternative scrolling.",
    );
    hasEverSeenModernTwitterProgressBar = true;
  }
  if (hasEverSeenModernTwitterProgressBar) {
    if (scrollData[1] > scrollData[3]) {
      scrollData[3]++;
    } else if (
      unsafeWindow.scrollY === scrollData[2] &&
      !isLastElementProgess
    ) {
      // There's a split % chance where the progressbar is hidden / no more but it hasn't scrolled yet.
      if (scrollData[1] > scrollData[4]) {
        scrollData[4]++;
      } else {
        ulog(
          "Progress Scroll locked. Giving up...",
          tweebGlobalAdded,
          unsafeWindow.scrollY === scrollData[2],
        );
        triggerSnackbar("Progressive Scroll Finished. Timeline locked up.");
        clearInterval(scrollData[0]);
        scrollData[0] = null;
        scrollData[3] = 0;
        scrollData[4] = 0;
      }
    }
  } else {
    if (unsafeWindow.scrollY === scrollData[2]) {
      if (scrollData[1] > scrollData[3]) {
        scrollData[3]++;
      } else {
        ulog(
          "Scroll locked. Giving up...",
          tweebGlobalAdded,
          unsafeWindow.scrollY === scrollData[2],
        );
        triggerSnackbar("Scroll Finished. Timeline locked up.");
        clearInterval(scrollData[0]);
        scrollData[0] = null;
        scrollData[3] = 0;
      }
    } else {
      scrollData[3] = 0;
    }
  }

  scrollData[2] = unsafeWindow.scrollY;
}

function DoomScroller() {
  if (scrollData[0]) {
    clearInterval(scrollData[0]);
    scrollData[0] = null;
  } else {
    if (document.querySelector("#load-more")) {
      scrollData[0] = setInterval(alternativeOldTwitterScrollLoop, 100);
    } else scrollData[0] = setInterval(scrollLoop, 100);
  }
}

// TSR Injection.

function HookDollarStore() {
  const seen = new WeakSet();
  const wrappedStreams = new WeakSet();

  const keyToName = new Map();     // full key -> operation name
  const queryIdToName = new Map(); // Relay queryId prefix -> operation name
  const reqIdToName = new Map();   // `${scope}:${requestId}` -> operation name

  function parseRelayKey(key) {
    const braceIdx = key.indexOf('{');
    if (braceIdx === -1) return { queryId: key, variables: null };

    const queryId = key.slice(0, braceIdx);
    let variables = null;
    try {
      variables = JSON.parse(key.slice(braceIdx));
    } catch { }
    return { queryId, variables };
  }

  function onRelayChunk(chunk, scope) {
    if (!chunk || typeof chunk !== 'object' || seen.has(chunk)) return;

    const hasKey = typeof chunk.key === 'string';
    const hasName = typeof chunk.name === 'string';
    const hasResult = Boolean(chunk.result && typeof chunk.result.value === 'string');

    ulog(chunk)

    if (!hasKey && !hasResult) return;
    seen.add(chunk);

    const { queryId, variables } = hasKey ? parseRelayKey(chunk.key) : { queryId: null, variables: null };

    // 1. Register name from `kind: 0` chunks: { kind: 0, requestId, key, name }
    if (hasName) {
      if (hasKey) {
        keyToName.set(chunk.key, chunk.name);
        if (queryId) queryIdToName.set(queryId, chunk.name);
      }
      if (chunk.requestId != null) {
        reqIdToName.set(`${scope}:${chunk.requestId}`, chunk.name);
      }
    }


    // 2. Process result from `kind: 1` chunks: { kind: 1, requestId, key, result: { kind: 0, value } }
    if (hasKey && hasResult) {
      const name =
        chunk.name ??
        keyToName.get(chunk.key) ??
        reqIdToName.get(`${scope}:${chunk.requestId}`) ??
        (queryId ? queryIdToName.get(queryId) : undefined) ??
        null;

      try {
        const json = JSON.parse(chunk.result.value);
        const realPath = `/graphql/${queryId}/${name}`
        ulog("XSSR CHECK", isParsable(realPath), name)
        if (isParsable(realPath)) {
          ulog('[X SSR Prefill]', {
            name,
            queryId,
            variables,
            chunk,
            data: json,
          });
          timelineExtractor(json)
        }
      } catch {
      }
    }
  }

  function wrapRefTable(table, scope) {
    return new Proxy(table, {
      set(target, prop, value, receiver) {
        // 1. Wrap Seroval stream objects (e.g. $R[60]) to catch .next(chunk) calls
        if (value && typeof value === 'object' && typeof value.next === 'function' && !wrappedStreams.has(value)) {
          wrappedStreams.add(value);
          try {
            const origNext = value.next;
            value.next = function (chunk) {
              onRelayChunk(chunk, scope);
              return origNext.apply(this, arguments);
            };
          } catch { }
        }

        // 2. Inspect values assigned directly to $R[index] (e.g. $R[55], $R[56], $R[61])
        onRelayChunk(value, scope);

        return Reflect.set(target, prop, value, receiver);
      },
    });
  }

  // Intercept (self.$R = self.$R || {})["tsr"] = []
  const scopes = {};
  const rootProxy = new Proxy(scopes, {
    set(target, scope, value, receiver) {
      if (Array.isArray(value)) {
        value = wrapRefTable(value, String(scope));
      }
      return Reflect.set(target, scope, value, receiver);
    },
  });

  Object.defineProperty(unsafeWindow, '$R', {
    configurable: true,
    enumerable: true,
    get() {
      return rootProxy;
    },
    set(val) {
      if (val && typeof val === 'object' && val !== rootProxy) {
        for (const [k, v] of Object.entries(val)) {
          rootProxy[k] = v;
        }
      }
    },
  });
}

(function () {
  "use strict";
  ulog("Hook Dollar Store");
  HookDollarStore();
  ulog("Injecting xhooks...");
  hook_regular_twitter();
  ulog("xhooks done! Preparing other functions...");

  // [Util] Any Twitter: Count total media
  unsafeWindow.TweebCount = TweebCountMedia;

  unsafeWindow.TweebDownload = TweebDownload;
  unsafeWindow.TweebArchive = TweebDownloadArchive;
  unsafeWindow.TweebWipeArchive = TweebWipeArchive;
  unsafeWindow.TweebArchiveDebug = debugStorage;

  // [Util] New Twitter: Download button
  unsafeWindow.TweebScroll = DoomScroller;
  // window.TweebIds = tweetIds;
  unsafeWindow.TweebScrollWRef = TweebScrollWithReference;
  ulog("Ready.");
})();
