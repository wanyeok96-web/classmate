(function () {
  "use strict";

  var STORAGE_KEY = "classmate_v1";
  var STORAGE_TEST_KEY = "__cm_storage_probe__";
  var BACKUP_FORMAT = "classmate_backup";
  var BACKUP_VERSION = 2;
  var persistFailNotified = false;
  var PDF_MAX_BYTES = 50 * 1024 * 1024;
  var PDF_IDB_NAME = "classmate_pdf_v1";
  var PDF_IDB_VERSION = 2;
  var PDF_IDB_STORE = "files";

  function pdfMaxSizeLabel() {
    return Math.round(PDF_MAX_BYTES / (1024 * 1024)) + "MB";
  }

  function pdfRefPerf(classId, assessmentId) {
    return "perf:" + classId + ":" + assessmentId;
  }

  function pdfRefActBulk(classId, activityId) {
    return "actbulk:" + classId + ":" + activityId;
  }

  function pdfRefActStudent(classId, activityId, studentId) {
    return "actstu:" + classId + ":" + activityId + ":" + studentId;
  }

  function isPdfUploadFile(file) {
    if (!file) return false;
    var name = String(file.name || "").toLowerCase();
    if (name.endsWith(".pdf")) return true;
    var mime = String(file.type || "").toLowerCase();
    return (
      !mime ||
      mime === "application/pdf" ||
      mime === "application/x-pdf" ||
      mime === "application/octet-stream"
    );
  }

  function hasPdfStored(obj) {
    if (!obj) return false;
    if (obj.fileRef) return true;
    return !!(obj.fileData && String(obj.fileData).length > 0);
  }
  var WD = ["일", "월", "화", "수", "목", "금", "토"];
  var PERF_RATINGS = [
    { value: "5", label: "매우잘함" },
    { value: "4", label: "잘함" },
    { value: "3", label: "보통" },
    { value: "2", label: "못함" },
    { value: "1", label: "매우못함" },
  ];

  var state = loadState();
  var PF_READINESS_ZONE_COUNT = 4;
  var portfolioFakeProgressTimer = null;
  var portfolioExportLockDepth = 0;
  var portfolioProgressRaf = null;
  var portfolioProgressPending = null;
  var toastTimer = null;
  var calEvPopoverAnchor = null;

  var ui = {
    perfSubject: "",
    perfUploadClassId: null,
    perfUploadAssessmentId: null,
    activitySubject: "",
    activityRecordClassId: null,
    activityRecordActivityId: null,
    reviewClassId: null,
    portfolioClassId: null,
    siClassId: null,
    studentIndividualOpenId: null,
    studentIndividualPanelTab: "basic",
    siPerfAssessmentId: null,
    siActivityId: null,
    selectedClassDetailId: null,
    classDetailPanel: "roster",
    classDetailAttendanceMonth: "",
    classDetailPerfAssessmentId: null,
  };

  var els = {};

  function uid() {
    return "cm_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 9);
  }

  function safeParse(raw, fallback) {
    try {
      return JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  }

  function emptySurvey() {
    return { title: "학기 학생 총평", intro: "", questions: [] };
  }

  function emptyClassData() {
    return {
      students: [],
      tasks: [],
      artifacts: [],
      survey: emptySurvey(),
      surveyResponses: [],
      portfolioGenerated: {},
      attendance: {},
      observations: [],
      structuredEval: {},
      perfUploads: {},
      activityRecords: {},
      activityBulkUploads: {},
    };
  }

  function normalizeStudentRecord(s) {
    return {
      id: s.id,
      grade: String(s.grade != null ? s.grade : "").trim(),
      classNum: String(s.classNum != null ? s.classNum : "").trim(),
      no: String(s.no != null ? s.no : "").trim(),
      name: String(s.name || "").trim(),
      career: String(s.career || "").trim(),
      notes: String(s.notes || "").trim(),
    };
  }

  function normalizeClassBucket(bucket) {
    bucket.students = (bucket.students || []).map(normalizeStudentRecord);
    if (!bucket.attendance || typeof bucket.attendance !== "object") bucket.attendance = {};
    if (!Array.isArray(bucket.observations)) bucket.observations = [];
    bucket.tasks = Array.isArray(bucket.tasks) ? bucket.tasks : [];
    bucket.artifacts = Array.isArray(bucket.artifacts) ? bucket.artifacts : [];
    bucket.survey = Object.assign(emptySurvey(), bucket.survey || {});
    bucket.survey.questions = Array.isArray(bucket.survey.questions) ? bucket.survey.questions : [];
    bucket.surveyResponses = Array.isArray(bucket.surveyResponses) ? bucket.surveyResponses : [];
    if (!bucket.portfolioGenerated) bucket.portfolioGenerated = {};
    if (!bucket.structuredEval || typeof bucket.structuredEval !== "object") bucket.structuredEval = {};
    if (!bucket.perfUploads || typeof bucket.perfUploads !== "object") bucket.perfUploads = {};
    if (!bucket.activityRecords || typeof bucket.activityRecords !== "object") bucket.activityRecords = {};
    if (!bucket.activityBulkUploads || typeof bucket.activityBulkUploads !== "object") bucket.activityBulkUploads = {};
    bucket.tasks.forEach(function (t) {
      if (t.teacherGuide === undefined) t.teacherGuide = "";
    });
    return bucket;
  }

  function currentMonthKey() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
  }

  function daysInMonthKey(monthKey) {
    var p = monthKey.split("-");
    var y = parseInt(p[0], 10);
    var m = parseInt(p[1], 10);
    if (isNaN(y) || isNaN(m)) return 31;
    return new Date(y, m, 0).getDate();
  }

  function classDetailTabLabel(c) {
    return (c.subject || "과목").trim() + " " + (c.classNum || "").trim() + "반";
  }

  function emptyTimetableGrid() {
    var rows = [];
    for (var i = 1; i <= 7; i++) {
      rows.push({ period: String(i), cells: ["", "", "", "", ""] });
    }
    return { weekdayLabels: ["월", "화", "수", "목", "금"], rows: rows };
  }

  function defaultState() {
    return {
      version: 5,
      teacher: { name: "", school: "", subject: "" },
      teacherTimetable: emptyTimetableGrid(),
      dashboard: emptyDashboard(),
      classes: [],
      classData: {},
      subjectPerf: {},
      subjectActivity: {},
    };
  }

  function emptyDashboard() {
    return {
      calendarYm: "",
      selectedDate: "",
      calendarEvents: [],
    };
  }

  var CAL_EVENT_CATEGORIES = [
    { id: "personal", label: "개인", color: "#5ac8fa" },
    { id: "class", label: "학급", color: "#34c759" },
    { id: "meeting", label: "회의", color: "#ff9500" },
    { id: "school", label: "학교", color: "#af52de" },
    { id: "other", label: "기타", color: "#8e8e93" },
  ];

  function calendarCategoryById(id) {
    for (var i = 0; i < CAL_EVENT_CATEGORIES.length; i++) {
      if (CAL_EVENT_CATEGORIES[i].id === id) return CAL_EVENT_CATEGORIES[i];
    }
    return null;
  }

  function ymdPad2(n) {
    return String(n).padStart(2, "0");
  }

  function ymdFromDate(d) {
    return d.getFullYear() + "-" + ymdPad2(d.getMonth() + 1) + "-" + ymdPad2(d.getDate());
  }

  function todayYmd() {
    return ymdFromDate(new Date());
  }

  function currentYm() {
    var d = new Date();
    return d.getFullYear() + "-" + ymdPad2(d.getMonth() + 1);
  }

  function dateFromYmd(s) {
    var p = String(s || "").split("-");
    if (p.length !== 3) return new Date(NaN);
    var y = parseInt(p[0], 10);
    var m = parseInt(p[1], 10) - 1;
    var day = parseInt(p[2], 10);
    if (isNaN(y) || isNaN(m) || isNaN(day)) return new Date(NaN);
    return new Date(y, m, day);
  }

  function normalizeDashboard(d) {
    var out = emptyDashboard();
    if (!d || typeof d !== "object") d = {};
    out.calendarYm = String(d.calendarYm || "").trim();
    if (!/^\d{4}-\d{2}$/.test(out.calendarYm)) out.calendarYm = currentYm();
    out.selectedDate = String(d.selectedDate || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(out.selectedDate)) out.selectedDate = todayYmd();
    if (isNaN(dateFromYmd(out.selectedDate).getTime())) out.selectedDate = todayYmd();
    out.calendarEvents = [];
    if (Array.isArray(d.calendarEvents)) {
      d.calendarEvents.forEach(function (ev) {
        if (!ev || typeof ev !== "object") return;
        var date = String(ev.date || "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
        var title = String(ev.title || "").trim();
        if (!title) return;
        var cat = String(ev.categoryId || "other");
        if (!calendarCategoryById(cat)) cat = "other";
        var allDay = !!ev.allDay;
        var st = "";
        var et = "";
        if (!allDay) {
          st = String(ev.startTime || "09:00").trim().slice(0, 5);
          if (!/^\d{2}:\d{2}$/.test(st)) st = "09:00";
          et = String(ev.endTime || "").trim().slice(0, 5);
          if (et && !/^\d{2}:\d{2}$/.test(et)) et = "";
        }
        out.calendarEvents.push({
          id: String(ev.id || "").trim() || uid(),
          date: date,
          categoryId: cat,
          allDay: allDay,
          startTime: st,
          endTime: et,
          title: title.slice(0, 120),
          detail: String(ev.detail || "").slice(0, 2000),
        });
      });
    }
    return out;
  }

  function ensureDashboard() {
    state.dashboard = normalizeDashboard(state.dashboard);
    return state.dashboard;
  }

  function isWeekendYmd(ymd) {
    var d = dateFromYmd(ymd);
    if (isNaN(d.getTime())) return false;
    var w = d.getDay();
    return w === 0 || w === 6;
  }

  function ymAddMonths(ym, delta) {
    var p = String(ym || currentYm()).split("-");
    var y = parseInt(p[0], 10);
    var m = parseInt(p[1], 10);
    if (isNaN(y) || isNaN(m)) return currentYm();
    var d0 = new Date(y, m - 1, 1);
    var d = new Date(d0.getFullYear(), d0.getMonth() + delta, 1);
    return d.getFullYear() + "-" + ymdPad2(d.getMonth() + 1);
  }

  function daysInMonth(y, m1to12) {
    return new Date(y, m1to12, 0).getDate();
  }

  function calendarEventsForDate(ymd) {
    ensureDashboard();
    var list = (state.dashboard.calendarEvents || []).filter(function (e) {
      return e && e.date === ymd;
    });
    list.sort(function (a, b) {
      var ad = !!a.allDay;
      var bd = !!b.allDay;
      if (ad !== bd) return ad ? -1 : 1;
      return String(a.startTime || "").localeCompare(String(b.startTime || ""));
    });
    return list;
  }

  var RT = typeof ClassMateReviewTemplates !== "undefined" ? ClassMateReviewTemplates : null;

  function fillOptionSelect(sel, options, selected) {
    if (!sel) return;
    var keep = selected != null ? String(selected) : sel.value;
    sel.innerHTML = '<option value="">선택</option>';
    (options || []).forEach(function (label) {
      var opt = document.createElement("option");
      opt.value = label;
      opt.textContent = label;
      if (label === keep) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  function classAreaOf(classId) {
    var c = classById(classId);
    return c && c.area ? String(c.area).trim() : "";
  }

  function reviewSpecsForArea(area) {
    if (!RT || !area) return null;
    return RT.specsByArea[area] || null;
  }

  function isStructuredReviewArea(area) {
    return !!(RT && area && RT.readyAreas[area] && reviewSpecsForArea(area));
  }

  function structuredReviewComingSoonHtml(area) {
    var label = area ? escapeHtml(area) : "선택한 영역";
    return (
      '<p class="cm-empty-hint cm-mate-review-soon">' +
      "<strong>" +
      label +
      "</strong> 영역의 학생 총평 문항은 <strong>곧 업데이트 예정</strong>입니다.<br />현재는 <strong>지리</strong> 영역만 이용할 수 있습니다.</p>"
    );
  }

  function emptyStructuredEvalResponse(specs) {
    return {
      areas: (specs || []).map(function () {
        return { scores: [null, null, null, null, null], note: "" };
      }),
      overall: "",
      updatedAt: "",
    };
  }

  function normalizeStructuredEvalResponse(ev, specs) {
    if (!ev || typeof ev !== "object") ev = emptyStructuredEvalResponse(specs);
    if (!Array.isArray(ev.areas)) ev.areas = [];
    while (ev.areas.length < specs.length) {
      ev.areas.push({ scores: [null, null, null, null, null], note: "" });
    }
    ev.areas = ev.areas.slice(0, specs.length);
    ev.areas.forEach(function (areaEl, a) {
      if (!areaEl || typeof areaEl !== "object") areaEl = { scores: [], note: "" };
      if (!Array.isArray(areaEl.scores)) areaEl.scores = [];
      while (areaEl.scores.length < specs[a].questions.length) areaEl.scores.push(null);
      areaEl.scores = areaEl.scores.slice(0, specs[a].questions.length);
      for (var q = 0; q < areaEl.scores.length; q++) {
        var s = areaEl.scores[q];
        areaEl.scores[q] = s === 1 || s === 2 || s === 3 || s === 4 || s === 5 ? s : null;
      }
      areaEl.note = areaEl.note != null ? String(areaEl.note) : "";
    });
    ev.overall = ev.overall != null ? String(ev.overall) : "";
    return ev;
  }

  function getStructuredEval(data, studentId, specs) {
    if (!data.structuredEval || typeof data.structuredEval !== "object") data.structuredEval = {};
    if (!data.structuredEval[studentId]) data.structuredEval[studentId] = emptyStructuredEvalResponse(specs);
    return normalizeStructuredEvalResponse(data.structuredEval[studentId], specs);
  }

  function resetStructuredEvalForStudent(classId, studentId) {
    if (!studentId) return false;
    var specs = reviewSpecsForArea(classAreaOf(classId));
    if (!specs) return false;
    var data = classDataFor(classId);
    if (!data) return false;
    if (!data.structuredEval || typeof data.structuredEval !== "object") data.structuredEval = {};
    data.structuredEval[studentId] = emptyStructuredEvalResponse(specs);
    persist();
    return true;
  }

  function saveStructuredEvalFromDom(data, studentId, specs, rootEl) {
    var root = rootEl || document;
    var ev = getStructuredEval(data, studentId, specs);
    specs.forEach(function (spec, a) {
      spec.questions.forEach(function (_q, q) {
        var inp = root.querySelector('input[name="ev_a' + a + "_q" + q + '"]:checked');
        ev.areas[a].scores[q] = inp ? parseInt(inp.value, 10) : null;
      });
      var noteEl = root.querySelector("#ev_note_" + a);
      ev.areas[a].note = noteEl ? noteEl.value.trim() : "";
    });
    var overallEl = root.querySelector("#ev_overall");
    ev.overall = overallEl ? overallEl.value.trim() : "";
    ev.updatedAt = new Date().toISOString();
    data.structuredEval[studentId] = ev;
    persist();
  }

  function renderStructuredReviewForm(host, classId, studentId) {
    if (!host) return;
    var area = classAreaOf(classId);
    if (!area) {
      host.innerHTML = '<p class="cm-empty-hint">클래스 개설 시 영역을 선택해 주세요.</p>';
      return;
    }
    if (!isStructuredReviewArea(area)) {
      host.innerHTML = structuredReviewComingSoonHtml(area);
      return;
    }
    var specs = reviewSpecsForArea(area);
    var data = classDataFor(classId);
    if (!data || !studentId) {
      host.innerHTML = '<p class="cm-empty-hint">학생을 선택하세요.</p>';
      return;
    }
    var ev = getStructuredEval(data, studentId, specs);
    host.innerHTML = "";
    specs.forEach(function (spec, a) {
      var card = document.createElement("div");
      card.className = "eval-block eval-area-card eval-area-card--" + a;
      var head = document.createElement("div");
      head.className = "eval-area-head";
      var badge = document.createElement("span");
      badge.className = "eval-area-badge";
      badge.textContent = spec.title;
      head.appendChild(badge);
      card.appendChild(head);
      var body = document.createElement("div");
      body.className = "eval-area-body";
      spec.questions.forEach(function (qtext, q) {
        var row = document.createElement("div");
        row.className = "eval-q-row";
        var pq = document.createElement("p");
        pq.className = "eval-q-text";
        pq.textContent = qtext;
        row.appendChild(pq);
        var scale = document.createElement("div");
        scale.className = "eval-scale";
        scale.setAttribute("role", "radiogroup");
        scale.setAttribute("aria-label", spec.title + " 문항 " + (q + 1));
        var name = "ev_a" + a + "_q" + q;
        var cur = ev.areas[a].scores[q];
        for (var v = 1; v <= 5; v++) {
          var lab = document.createElement("label");
          lab.className = "eval-scale-opt";
          var inp = document.createElement("input");
          inp.type = "radio";
          inp.name = name;
          inp.value = String(v);
          if (cur === v) inp.checked = true;
          lab.appendChild(inp);
          lab.appendChild(document.createTextNode(String(v) + "점"));
          scale.appendChild(lab);
        }
        row.appendChild(scale);
        body.appendChild(row);
      });
      var noteRow = document.createElement("div");
      noteRow.className = "eval-note-row";
      var noteIntro = document.createElement("p");
      noteIntro.className = "eval-q-text";
      noteIntro.textContent = spec.title + " 영역과 관련하여 학생에 대해 별도로 기재하고 싶은 내용을 자유롭게 기술해 주세요.";
      noteRow.appendChild(noteIntro);
      var ta = document.createElement("textarea");
      ta.className = "school-filter-select cm-eval-note-ta";
      ta.id = "ev_note_" + a;
      ta.rows = 3;
      ta.value = ev.areas[a].note || "";
      noteRow.appendChild(ta);
      body.appendChild(noteRow);
      card.appendChild(body);
      host.appendChild(card);
    });
    var ov = document.createElement("div");
    ov.className = "eval-block eval-overall-row";
    var hov = document.createElement("h4");
    hov.textContent = "종합 의견";
    ov.appendChild(hov);
    var taO = document.createElement("textarea");
    taO.className = "school-filter-select eval-overall-ta";
    taO.id = "ev_overall";
    taO.rows = 5;
    taO.value = ev.overall || "";
    ov.appendChild(taO);
    host.appendChild(ov);
  }

  function renderReviewAreaOutline(host, area) {
    if (!host) return;
    if (!isStructuredReviewArea(area)) {
      host.hidden = true;
      host.innerHTML = "";
      return;
    }
    var specs = reviewSpecsForArea(area);
    var html = '<ul class="cm-mate-review-outline-list">';
    specs.forEach(function (spec, idx) {
      html += "<li><strong>" + escapeHtml(spec.title) + "</strong> · 문항 " + spec.questions.length + "개</li>";
    });
    html += "</ul>";
    host.innerHTML = html;
    host.hidden = false;
  }

  function normalizeLoadedState(parsed) {
    if (!parsed || typeof parsed !== "object") return defaultState();
    var st = defaultState();

    if (parsed.teacher) {
      st.teacher = Object.assign(st.teacher, parsed.teacher);
      if (st.teacher.subject === undefined) st.teacher.subject = "";
    }

    st.classes = Array.isArray(parsed.classes) ? parsed.classes.slice() : [];
    st.classData = parsed.classData && typeof parsed.classData === "object" ? parsed.classData : {};

    if (st.classes.length === 0 && parsed.meta && !parsed.classData) {
      return migrateFromLegacy(parsed);
    }

    st.subjectPerf = parsed.subjectPerf && typeof parsed.subjectPerf === "object" ? parsed.subjectPerf : {};
    Object.keys(st.subjectPerf).forEach(function (subj) {
      var sp = st.subjectPerf[subj];
      if (!sp || typeof sp !== "object") {
        delete st.subjectPerf[subj];
        return;
      }
      if (!Array.isArray(sp.assessments)) sp.assessments = [];
      sp.assessments = sp.assessments
        .map(normalizeSubjectAssessment)
        .filter(function (a) {
          return !!a;
        });
    });

    st.subjectActivity = parsed.subjectActivity && typeof parsed.subjectActivity === "object" ? parsed.subjectActivity : {};
    Object.keys(st.subjectActivity).forEach(function (subj) {
      var sa = st.subjectActivity[subj];
      if (!sa || typeof sa !== "object") {
        delete st.subjectActivity[subj];
        return;
      }
      if (!Array.isArray(sa.activities)) sa.activities = [];
      sa.activities = sa.activities
        .map(normalizeSubjectActivity)
        .filter(function (a) {
          return !!a;
        });
    });

    st.classes.forEach(function (c) {
      c.school = "";
      if (c.area === undefined) c.area = "";
      if (c.room === undefined) c.room = "";
      var bucket = ensureClassBucket(c.id, st);
      if (!bucket.portfolioGenerated) bucket.portfolioGenerated = {};
      bucket.tasks.forEach(function (t) {
        if (t.teacherGuide === undefined) t.teacherGuide = "";
      });
    });

    var validClassIds = {};
    st.classes.forEach(function (c) {
      validClassIds[c.id] = true;
    });
    Object.keys(st.classData).forEach(function (id) {
      if (!validClassIds[id]) delete st.classData[id];
    });

    if (parsed.teacherTimetable && parsed.teacherTimetable.rows) {
      st.teacherTimetable = normalizeTeacherTimetable(parsed.teacherTimetable, st.classes);
    }

    st.dashboard = normalizeDashboard(parsed.dashboard);

    return st;
  }

  function normalizeSubjectAssessment(a) {
    if (!a || !a.id) return null;
    var maxScore = parseInt(a.maxScore, 10);
    if (isNaN(maxScore) || maxScore < 1) maxScore = 100;
    return {
      id: a.id,
      title: String(a.title || "").trim(),
      maxScore: maxScore,
      description: String(a.description || ""),
      createdAt: a.createdAt || "",
    };
  }

  function normalizeSubjectActivity(a) {
    if (!a || !a.id) return null;
    return {
      id: a.id,
      title: String(a.title || "").trim(),
      description: String(a.description || ""),
      createdAt: a.createdAt || "",
    };
  }

  function migrateFromLegacy(parsed) {
    var meta = parsed.meta || {};
    var classId = uid();
    var st = defaultState();
    st.teacher.name = meta.teacher || st.teacher.name;
    st.teacher.school = meta.school || st.teacher.school;
    st.classes = [
      {
        id: classId,
        school: "",
        grade: meta.grade || "",
        classNum: meta.classNum || "",
        subject: meta.subject || "",
        semester: "",
        memo: "",
        createdAt: new Date().toISOString(),
      },
    ];
    st.classData[classId] = {
      students: Array.isArray(parsed.students) ? parsed.students : [],
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts : [],
      survey: Object.assign(emptySurvey(), parsed.survey || {}),
      surveyResponses: Array.isArray(parsed.surveyResponses) ? parsed.surveyResponses : [],
      portfolioGenerated: {},
    };
    st.classData[classId].survey.questions = Array.isArray(st.classData[classId].survey.questions)
      ? st.classData[classId].survey.questions
      : [];
    return st;
  }

  function isLocalStorageAvailable() {
    try {
      localStorage.setItem(STORAGE_TEST_KEY, "1");
      localStorage.removeItem(STORAGE_TEST_KEY);
      return true;
    } catch (e) {
      return false;
    }
  }

  function loadState() {
    if (!isLocalStorageAvailable()) return defaultState();
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      return normalizeLoadedState(safeParse(raw, null));
    } catch (e) {
      return defaultState();
    }
  }

  function openPdfIdb() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) {
        reject(new Error("indexedDB unavailable"));
        return;
      }
      var req = indexedDB.open(PDF_IDB_NAME, PDF_IDB_VERSION);
      req.onerror = function () {
        reject(req.error || new Error("idb open failed"));
      };
      req.onupgradeneeded = function (ev) {
        var db = ev.target.result;
        if (!db.objectStoreNames.contains(PDF_IDB_STORE)) {
          db.createObjectStore(PDF_IDB_STORE);
        }
      };
      req.onblocked = function () {
        reject(new Error("idb blocked"));
      };
      req.onsuccess = function () {
        resolve(req.result);
      };
    });
  }

  function toIdbPdfBytes(buffer) {
    if (buffer instanceof Uint8Array) return buffer;
    if (buffer instanceof ArrayBuffer) return new Uint8Array(buffer);
    return new Uint8Array(buffer);
  }

  function idbResultToArrayBuffer(result) {
    if (!result) return Promise.resolve(null);
    if (result instanceof ArrayBuffer) return Promise.resolve(result);
    if (ArrayBuffer.isView(result)) {
      return Promise.resolve(result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength));
    }
    if (typeof Blob !== "undefined" && result instanceof Blob) {
      return result.arrayBuffer();
    }
    return Promise.resolve(null);
  }

  function idbPutPdfBuffer(key, buffer) {
    var bytes = toIdbPdfBytes(buffer);
    var value = typeof Blob !== "undefined" ? new Blob([bytes], { type: "application/pdf" }) : bytes;
    return openPdfIdb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(PDF_IDB_STORE, "readwrite");
        var store = tx.objectStore(PDF_IDB_STORE);
        var req = store.put(value, key);
        req.onerror = function () {
          reject(req.error || new Error("idb put failed"));
        };
        tx.oncomplete = function () {
          db.close();
          resolve();
        };
        tx.onerror = function () {
          db.close();
          reject(tx.error || new Error("idb transaction failed"));
        };
        tx.onabort = function () {
          db.close();
          reject(tx.error || new Error("idb transaction aborted"));
        };
      });
    });
  }

  function idbGetPdfBuffer(key) {
    return openPdfIdb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(PDF_IDB_STORE, "readonly");
        var req = tx.objectStore(PDF_IDB_STORE).get(key);
        req.onsuccess = function () {
          db.close();
          idbResultToArrayBuffer(req.result).then(resolve, reject);
        };
        req.onerror = function () {
          db.close();
          reject(req.error || new Error("idb get failed"));
        };
        tx.onerror = function () {
          db.close();
          reject(tx.error || new Error("idb read failed"));
        };
      });
    });
  }

  function idbDeletePdfKey(key) {
    if (!key) return Promise.resolve();
    return openPdfIdb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(PDF_IDB_STORE, "readwrite");
        tx.oncomplete = function () {
          db.close();
          resolve();
        };
        tx.onerror = function () {
          db.close();
          reject(tx.error || new Error("idb delete failed"));
        };
        tx.objectStore(PDF_IDB_STORE).delete(key);
      });
    });
  }

  function clearAllPdfIdb() {
    if (!window.indexedDB) return Promise.resolve();
    return openPdfIdb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(PDF_IDB_STORE, "readwrite");
        tx.oncomplete = function () {
          db.close();
          resolve();
        };
        tx.onerror = function () {
          db.close();
          reject(tx.error || new Error("idb clear failed"));
        };
        tx.objectStore(PDF_IDB_STORE).clear();
      });
    });
  }

  function dropFileDataField(obj) {
    if (obj && obj.fileData) delete obj.fileData;
  }

  function buildPersistPayload(st) {
    var snapshot;
    try {
      snapshot = JSON.parse(JSON.stringify(st));
    } catch (e) {
      snapshot = defaultState();
    }
    (snapshot.classes || []).forEach(function (c) {
      var data = snapshot.classData && snapshot.classData[c.id];
      if (!data) return;
      Object.keys(data.perfUploads || {}).forEach(function (k) {
        dropFileDataField(data.perfUploads[k]);
      });
      Object.keys(data.activityBulkUploads || {}).forEach(function (k) {
        dropFileDataField(data.activityBulkUploads[k]);
      });
      Object.keys(data.activityRecords || {}).forEach(function (actId) {
        var recs = data.activityRecords[actId];
        Object.keys(recs || {}).forEach(function (sid) {
          dropFileDataField(recs[sid]);
        });
      });
      (data.artifacts || []).forEach(function (art) {
        dropFileDataField(art);
      });
    });
    return snapshot;
  }

  function clearInMemoryFileDataIfRef(obj) {
    if (obj && obj.fileRef && obj.fileData) delete obj.fileData;
  }

  function walkInMemoryClearFileData() {
    state.classes.forEach(function (c) {
      var data = state.classData[c.id];
      if (!data) return;
      Object.keys(data.perfUploads || {}).forEach(function (k) {
        clearInMemoryFileDataIfRef(data.perfUploads[k]);
      });
      Object.keys(data.activityBulkUploads || {}).forEach(function (k) {
        clearInMemoryFileDataIfRef(data.activityBulkUploads[k]);
      });
      Object.keys(data.activityRecords || {}).forEach(function (actId) {
        var recs = data.activityRecords[actId];
        Object.keys(recs || {}).forEach(function (sid) {
          clearInMemoryFileDataIfRef(recs[sid]);
        });
      });
    });
  }

  function persist() {
    if (!isLocalStorageAvailable()) {
      if (!persistFailNotified) {
        persistFailNotified = true;
        toast("데이터를 저장할 수 없습니다. 시크릿 모드를 끄거나 Chrome·Edge 일반 창에서 다시 열어 주세요.");
      }
      return false;
    }
    try {
      var payload = buildPersistPayload(state);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      walkInMemoryClearFileData();
      persistFailNotified = false;
      return true;
    } catch (e) {
      if (compactLocalStorageFromMemory()) {
        persistFailNotified = false;
        return true;
      }
      if (!persistFailNotified) {
        persistFailNotified = true;
        toast(storageQuotaErrorHint(e));
      }
      return false;
    }
  }

  function purgeAllPdfFileDataFromMemory() {
    state.classes.forEach(function (c) {
      var data = state.classData[c.id];
      if (!data) return;
      Object.keys(data.perfUploads || {}).forEach(function (k) {
        dropFileDataField(data.perfUploads[k]);
      });
      Object.keys(data.activityBulkUploads || {}).forEach(function (k) {
        dropFileDataField(data.activityBulkUploads[k]);
      });
      Object.keys(data.activityRecords || {}).forEach(function (actId) {
        var recs = data.activityRecords[actId];
        Object.keys(recs || {}).forEach(function (sid) {
          dropFileDataField(recs[sid]);
        });
      });
    });
  }

  function persistMetadataAfterPdfSave() {
    purgeAllPdfFileDataFromMemory();
    if (persist()) return true;
    return compactLocalStorageFromMemory();
  }

  function compactLocalStorageFromMemory() {
    if (!isLocalStorageAvailable()) return false;
    var payload = buildPersistPayload(state);
    var json;
    try {
      json = JSON.stringify(payload);
    } catch (e) {
      return false;
    }
    try {
      localStorage.setItem(STORAGE_KEY, json);
      walkInMemoryClearFileData();
      return true;
    } catch (e1) {
      try {
        localStorage.removeItem(STORAGE_KEY);
        localStorage.setItem(STORAGE_KEY, json);
        walkInMemoryClearFileData();
        return true;
      } catch (e2) {
        return false;
      }
    }
  }

  function storageQuotaErrorHint(err) {
    if (err && (err.name === "QuotaExceededError" || err.code === 22 || err.code === 1014)) {
      return "브라우저 저장 한도가 가득 찼습니다. 예전 PDF 데이터가 남아 있을 수 있어요. 페이지를 새로고침한 뒤 다시 시도하거나, 관리실에서 백업 후 데이터 초기화를 해 보세요.";
    }
    if (err && (err.message === "idb blocked" || err.name === "InvalidStateError")) {
      return "다른 탭에서 클래스매이트가 열려 있으면 닫은 뒤 다시 시도해 주세요.";
    }
    if (err && err.name === "NotFoundError") {
      return "PDF 저장소를 초기화하지 못했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.";
    }
    return "PDF 저장에 실패했습니다. 페이지를 새로고침하거나 Chrome·Edge 일반 창에서 다시 시도해 주세요.";
  }

  function migrateLegacyPdfBlobsToIdb() {
    if (!window.indexedDB) return Promise.resolve();
    var jobs = [];
    state.classes.forEach(function (c) {
      var data = state.classData[c.id];
      if (!data) return;
      Object.keys(data.perfUploads || {}).forEach(function (aid) {
        var up = data.perfUploads[aid];
        if (!up || !up.fileData || up.fileRef) return;
        var key = pdfRefPerf(c.id, aid);
        var bytes = base64ToUint8Array(up.fileData);
        jobs.push(
          idbPutPdfBuffer(key, bytes).then(function () {
            up.fileRef = key;
            delete up.fileData;
          })
        );
      });
      Object.keys(data.activityBulkUploads || {}).forEach(function (aid) {
        var up = data.activityBulkUploads[aid];
        if (!up || !up.fileData || up.fileRef) return;
        var key = pdfRefActBulk(c.id, aid);
        var bytes = base64ToUint8Array(up.fileData);
        jobs.push(
          idbPutPdfBuffer(key, bytes).then(function () {
            up.fileRef = key;
            delete up.fileData;
          })
        );
      });
      Object.keys(data.activityRecords || {}).forEach(function (actId) {
        var recs = data.activityRecords[actId] || {};
        Object.keys(recs).forEach(function (sid) {
          var rec = recs[sid];
          if (!rec || !rec.fileData || rec.fileRef) return;
          var key = pdfRefActStudent(c.id, actId, sid);
          var bytes = base64ToUint8Array(rec.fileData);
          jobs.push(
            idbPutPdfBuffer(key, bytes).then(function () {
              rec.fileRef = key;
              delete rec.fileData;
            })
          );
        });
      });
    });
    if (!jobs.length) return Promise.resolve();
    return Promise.all(jobs).then(function () {
      persist();
    });
  }

  function classById(id) {
    return state.classes.find(function (c) {
      return c.id === id;
    });
  }

  function ensureClassBucket(classId, st) {
    var root = st || state;
    if (!root.classData[classId]) root.classData[classId] = emptyClassData();
    return normalizeClassBucket(root.classData[classId]);
  }

  function classDataFor(classId) {
    if (!classId) return null;
    return ensureClassBucket(classId);
  }

  function syncUiClassIds() {
    if (!ui.perfUploadClassId && state.classes[0]) ui.perfUploadClassId = state.classes[0].id;
    if (!ui.activityRecordClassId && state.classes[0]) ui.activityRecordClassId = state.classes[0].id;
    if (!ui.reviewClassId && state.classes[0]) ui.reviewClassId = state.classes[0].id;
    if (!ui.siClassId && state.classes[0]) ui.siClassId = state.classes[0].id;
    if (!ui.portfolioClassId && state.classes[0]) ui.portfolioClassId = state.classes[0].id;
  }

  function classDisplayName(c) {
    if (!c) return "—";
    var bits = [];
    if (c.grade || c.classNum) bits.push((c.grade || "") + "학년 " + (c.classNum || "") + "반");
    if (c.subject) bits.push(c.subject);
    var room = (c.room || "").trim();
    if (room) bits.push(room);
    if (c.semester === "1") bits.push("1학기");
    if (c.semester === "2") bits.push("2학기");
    if (c.memo) bits.push("(" + c.memo + ")");
    return bits.join(" · ") || "수업";
  }

  function classTimetableOptionLabel(c) {
    if (!c) return "—";
    var bits = [];
    if (c.grade || c.classNum) bits.push(classRowLabel(c));
    if (c.subject) bits.push((c.subject || "").trim());
    var room = (c.room || "").trim();
    if (room) bits.push(room);
    return bits.join(" · ") || classDisplayName(c);
  }

  function homeLessonButtonInnerHtml(c) {
    if (!c) return "";
    var g = String(c.grade || "").trim();
    var n = String(c.classNum || "").trim();
    var line1 = (g ? g + "학년 " : "") + (n ? n + "반" : "");
    if (!line1.trim()) line1 = classRowLabel(c);
    var line2 = String(c.subject || "").trim();
    var line3 = String(c.room || "").trim();
    var html = '<span class="cm-home-lesson-btn__line cm-home-lesson-btn__line--grade">' + escapeHtml(line1) + "</span>";
    html += '<span class="cm-home-lesson-btn__line cm-home-lesson-btn__line--subject">' + escapeHtml(line2 || "—") + "</span>";
    if (line3) {
      html += '<span class="cm-home-lesson-btn__line cm-home-lesson-btn__line--room">' + escapeHtml(line3) + "</span>";
    }
    return html;
  }

  function timetableClassSelectOptionsHtml(selectedClassId) {
    var html = '<option value="">—</option>';
    if (!state.classes.length) {
      html += '<option value="" disabled>개설된 클래스 없음</option>';
      return html;
    }
    classesSortedForDisplay().forEach(function (c) {
      html +=
        '<option value="' +
        escapeAttr(c.id) +
        '"' +
        (c.id === selectedClassId ? " selected" : "") +
        ">" +
        escapeHtml(classTimetableOptionLabel(c)) +
        "</option>";
    });
    return html;
  }

  function normalizeTimetableCellToClassId(cell, classesOpt) {
    var v = String(cell != null ? cell : "").trim();
    if (!v) return "";
    var list = classesOpt || state.classes;
    if (
      list.some(function (c) {
        return c.id === v;
      })
    ) {
      return v;
    }
    var matches = findClassesForTimetableSubject(v, list);
    return matches.length ? matches[0].id : "";
  }

  function normalizeTeacherTimetable(tt, classesOpt) {
    var grid = tt && tt.rows ? tt : emptyTimetableGrid();
    if (!grid.weekdayLabels || !grid.weekdayLabels.length) {
      grid.weekdayLabels = ["월", "화", "수", "목", "금"];
    }
    var rows = [];
    for (var i = 1; i <= 7; i++) {
      var period = String(i);
      var old =
        (grid.rows || []).find(function (r) {
          return String(r.period) === period;
        }) || grid.rows[i - 1];
      var cells = old && Array.isArray(old.cells) ? old.cells.slice(0, 5) : [];
      while (cells.length < 5) cells.push("");
      cells = cells.map(function (cell) {
        return normalizeTimetableCellToClassId(cell, classesOpt);
      });
      rows.push({ period: period, cells: cells });
    }
    return { weekdayLabels: grid.weekdayLabels, rows: rows };
  }

  function purgeClassFromTimetable(classId) {
    if (!classId || !state.teacherTimetable || !state.teacherTimetable.rows) return;
    state.teacherTimetable.rows.forEach(function (row) {
      if (!row.cells) return;
      row.cells.forEach(function (cell, ci) {
        if (cell === classId) row.cells[ci] = "";
      });
    });
    state.teacherTimetable = normalizeTeacherTimetable(state.teacherTimetable, state.classes);
  }

  function timetableClassIdAt(col, periodIndex) {
    var grid = state.teacherTimetable;
    var rows = grid.rows || [];
    var row = rows.find(function (r) {
      return String(r.period) === String(periodIndex);
    });
    if (!row || !row.cells) return "";
    return normalizeTimetableCellToClassId(row.cells[col]);
  }

  function fillClassSelect(select, selectedId) {
    if (!select) return;
    var prev = select.value;
    select.innerHTML = "";
    if (state.classes.length === 0) {
      var empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "개설된 수업 없음";
      select.appendChild(empty);
      return;
    }
    classesSortedForDisplay().forEach(function (c) {
      var opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = classDisplayName(c);
      select.appendChild(opt);
    });
    var use = selectedId || prev;
    if (use && select.querySelector('option[value="' + use + '"]')) select.value = use;
    else select.value = state.classes[0].id;
  }

  function parseSortNum(val) {
    var n = parseInt(String(val || "").replace(/\D/g, ""), 10);
    return isNaN(n) ? 9999 : n;
  }

  function compareStudentsForSort(a, b) {
    var ga = parseSortNum(a.grade);
    var gb = parseSortNum(b.grade);
    if (ga !== gb) return ga - gb;
    var ba = parseSortNum(a.classNum);
    var bb = parseSortNum(b.classNum);
    if (ba !== bb) return ba - bb;
    var cmpClass = String(a.classNum || "").localeCompare(String(b.classNum || ""), "ko", {
      numeric: true,
      sensitivity: "base",
    });
    if (cmpClass !== 0) return cmpClass;
    var na = parseSortNum(a.no);
    var nb = parseSortNum(b.no);
    if (na !== nb) return na - nb;
    return String(a.no || "").localeCompare(String(b.no || ""), "ko", { numeric: true });
  }

  function studentsSorted(classId) {
    var data = classDataFor(classId);
    if (!data) return [];
    return data.students.slice().sort(compareStudentsForSort);
  }

  function nextStudentIdAfter(classId, currentSid) {
    var list = studentsSorted(classId);
    if (!list.length) return null;
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === currentSid) {
        idx = i;
        break;
      }
    }
    if (idx < 0) return list[0].id;
    if (idx >= list.length - 1) return null;
    return list[idx + 1].id;
  }

  function studentById(classId, sid) {
    var data = classDataFor(classId);
    if (!data) return null;
    return data.students.find(function (s) {
      return s.id === sid;
    });
  }

  function studentRosterParts(s, classId) {
    if (!s) return { grade: "", classNum: "", no: "", name: "", gradeText: "—", classNumText: "—", noText: "—", nameText: "—" };
    var c = classId ? classById(classId) : null;
    var grade = String(s.grade != null && s.grade !== "" ? s.grade : c && c.grade ? c.grade : "").trim();
    var classNum = String(s.classNum != null && s.classNum !== "" ? s.classNum : c && c.classNum ? c.classNum : "").trim();
    var no = String(s.no != null ? s.no : "").trim();
    var name = String(s.name || "").trim();
    return {
      grade: grade,
      classNum: classNum,
      no: no,
      name: name,
      gradeText: grade ? grade + "학년" : "—",
      classNumText: classNum ? classNum + "반" : "—",
      noText: no ? no + "번" : "—",
      nameText: name || "—",
    };
  }

  function studentLabel(s, classId) {
    if (!s) return "—";
    var p = studentRosterParts(s, classId);
    var bits = [];
    if (p.grade) bits.push(p.grade + "학년");
    if (p.classNum) bits.push(p.classNum + "반");
    if (p.no) bits.push(p.noText);
    if (p.name) bits.push(p.name);
    return bits.length ? bits.join(" ") : "—";
  }

  function padRosterDigits(val) {
    var s = String(val != null ? val : "")
      .trim()
      .replace(/\D/g, "");
    if (!s) return "00";
    if (s.length === 1) return "0" + s;
    return s;
  }

  function studentIdCode(s, classId) {
    var p = studentRosterParts(s, classId);
    var grade = String(p.grade || "0")
      .trim()
      .replace(/\D/g, "");
    if (!grade) grade = "0";
    return grade + padRosterDigits(p.classNum) + padRosterDigits(p.no);
  }

  /** 학생 개별 관리·포트폴리오 탭 전용 (학번 + 이름, 예: 20101 김개똥) */
  function studentListDisplayLabel(s, classId) {
    if (!s) return "—";
    var p = studentRosterParts(s, classId);
    return studentIdCode(s, classId) + " " + (p.name || "이름 없음");
  }

  function studentTableHeadHtml(extraTh) {
    return "<th>학년</th><th>반</th><th>번호</th><th>성명</th>" + (extraTh || "");
  }

  function studentTableCellsHtml(s, classId) {
    var p = studentRosterParts(s, classId);
    return (
      "<td>" +
      escapeHtml(p.gradeText) +
      "</td><td>" +
      escapeHtml(p.classNumText) +
      "</td><td>" +
      escapeHtml(p.noText) +
      "</td><td>" +
      escapeHtml(p.nameText) +
      "</td>"
    );
  }

  function artifactFor(classId, taskId, studentId) {
    var data = classDataFor(classId);
    if (!data) return null;
    return data.artifacts.find(function (a) {
      return a.taskId === taskId && a.studentId === studentId;
    });
  }

  function surveyResponseFor(classId, studentId) {
    var data = classDataFor(classId);
    if (!data) return null;
    return data.surveyResponses.find(function (r) {
      return r.studentId === studentId;
    });
  }

  function ensureSurveyResponse(classId, studentId) {
    var data = classDataFor(classId);
    if (!data) return { studentId: studentId, answers: {}, teacherReview: "", updatedAt: "" };
    var row = surveyResponseFor(classId, studentId);
    if (row) return row;
    row = { studentId: studentId, answers: {}, teacherReview: "", updatedAt: "" };
    data.surveyResponses.push(row);
    return row;
  }

  function questionKindLabel(kind) {
    if (kind === "long") return "서술";
    if (kind === "scale") return "5점 척도";
    return "단답";
  }

  function toast(msg) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      els.toast.hidden = true;
    }, 2400);
  }

  function openModal(id) {
    var root = document.getElementById(id);
    if (root) root.hidden = false;
  }

  function closeModal(id) {
    var root = document.getElementById(id);
    if (root) root.hidden = true;
  }

  function activateTab(id) {
    els.tabs.forEach(function (btn) {
      var on = btn.getAttribute("data-tab-target") === id;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    els.panels.forEach(function (panel) {
      var on = panel.getAttribute("data-tab-panel") === id;
      panel.hidden = !on;
      panel.classList.toggle("is-active", on);
    });
    if (id !== "classes") {
      ui.selectedClassDetailId = null;
      hideClassStudentDetail();
    }
    if (id === "student-individual") renderStudentIndividual();
    if (id === "home") renderHome();
  }

  function findClassesForTimetableSubject(subjectText, classesOpt) {
    var key = String(subjectText || "").trim();
    if (!key) return [];
    var list = classesOpt || state.classes;
    var exact = list.filter(function (c) {
      return (c.subject || "").trim() === key;
    });
    if (exact.length) return exact;
    var keyLo = key.toLowerCase();
    return list.filter(function (c) {
      var subj = (c.subject || "").trim();
      if (!subj) return false;
      var lo = subj.toLowerCase();
      return lo.indexOf(keyLo) >= 0 || keyLo.indexOf(lo) >= 0;
    });
  }

  function openClassInManagement(classId) {
    if (!classId || !classById(classId)) return;
    activateTab("classes");
    ui.selectedClassDetailId = classId;
    ui.classDetailPanel = "roster";
    syncClassStudentDetailPanel();
    renderClassList();
    if (els.classStudentDetailCard) {
      requestAnimationFrame(function () {
        els.classStudentDetailCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
  }

  function fillStudentSelect(select, classId, includePlaceholder) {
    if (!select) return;
    var prev = select.value;
    select.innerHTML = "";
    if (includePlaceholder) {
      var ph = document.createElement("option");
      ph.value = "";
      ph.textContent = "학생 선택";
      select.appendChild(ph);
    }
    studentsSorted(classId).forEach(function (s) {
      var opt = document.createElement("option");
      opt.value = s.id;
      opt.textContent = studentLabel(s, classId);
      select.appendChild(opt);
    });
    if (prev && select.querySelector('option[value="' + prev + '"]')) select.value = prev;
  }

  /* ——— 시간표 ——— */
  function renderTimetableEditor() {
    var host = els.teacherTimetableHost;
    if (!host) return;
    var grid = normalizeTeacherTimetable(state.teacherTimetable, state.classes);
    state.teacherTimetable = grid;
    var wd = grid.weekdayLabels || ["월", "화", "수", "목", "금"];
    var html = '<table class="cm-grid-tt-editor"><thead><tr><th>교시</th>';
    wd.forEach(function (d) {
      html += "<th>" + escapeHtml(d) + "</th>";
    });
    html += "</tr></thead><tbody>";
    (grid.rows || []).forEach(function (row, ri) {
      html += "<tr><th>" + escapeHtml(row.period) + "교시</th>";
      (row.cells || []).forEach(function (cell, ci) {
        var classId = normalizeTimetableCellToClassId(cell);
        html +=
          '<td><select class="school-filter-select cm-input-text cm-grid-tt-cell" data-tt-row="' +
          ri +
          '" data-tt-col="' +
          ci +
          '" aria-label="' +
          escapeAttr(row.period + "교시 " + (wd[ci] || "")) +
          '">' +
          timetableClassSelectOptionsHtml(classId) +
          "</select></td>";
      });
      html += "</tr>";
    });
    html += "</tbody></table>";
    if (!state.classes.length) {
      html += '<p class="cm-settings-note cm-settings-note--spaced">먼저 위에서 클래스를 개설하면 시간표에 선택할 수 있습니다.</p>';
    }
    host.innerHTML = html;
  }

  function saveTimetableFromDom() {
    if (!els.teacherTimetableHost) return;
    if (!state.teacherTimetable || !state.teacherTimetable.rows) {
      state.teacherTimetable = emptyTimetableGrid();
    }
    var selects = els.teacherTimetableHost.querySelectorAll("select.cm-grid-tt-cell");
    selects.forEach(function (sel) {
      var ri = parseInt(sel.getAttribute("data-tt-row"), 10);
      var ci = parseInt(sel.getAttribute("data-tt-col"), 10);
      if (!isNaN(ri) && !isNaN(ci) && state.teacherTimetable.rows[ri]) {
        state.teacherTimetable.rows[ri].cells[ci] = sel.value || "";
      }
    });
    state.teacherTimetable = normalizeTeacherTimetable(state.teacherTimetable, state.classes);
    if (!persist()) {
      toast("시간표를 저장하지 못했습니다. 브라우저 저장 공간을 확인해 주세요.");
      return;
    }
    toast("시간표를 저장했습니다.");
    renderHome();
  }

  function todayWeekdayCol() {
    var d = new Date().getDay();
    if (d === 0 || d === 6) return -1;
    return d - 1;
  }

  function buildCalendarCellEventsHtml(ymd) {
    var evs = calendarEventsForDate(ymd);
    if (!evs.length) return '<div class="cm-home-cal-evlist"></div>';
    var lines = [];
    var show = evs.slice(0, 4);
    show.forEach(function (ev) {
      var c = calendarCategoryById(ev.categoryId);
      var color = c ? c.color : "#8e8e93";
      var rawTit = ev.title || "";
      var tit = rawTit.length > 16 ? rawTit.slice(0, 14) + "…" : rawTit;
      var timeStr = "";
      if (ev.allDay) {
        timeStr = "종일";
      } else {
        timeStr = ev.startTime || "";
        if (ev.endTime && String(ev.endTime).trim()) {
          timeStr = (ev.startTime || "") + "–" + ev.endTime;
        }
      }
      var tip = (ev.allDay ? "하루 종일\n" : "") + rawTit + (ev.detail ? "\n\n" + ev.detail : "");
      lines.push(
        '<button type="button" class="cm-home-cal-ev" data-home-action="cal-ev-open" data-cal-ev-id="' +
          escapeAttr(ev.id) +
          '" title="' +
          escapeAttr(tip) +
          '"><span class="cm-home-cal-ev-dot" style="background:' +
          escapeHtml(color) +
          '"></span><span class="cm-home-cal-ev-time">' +
          escapeHtml(timeStr) +
          '</span><span class="cm-home-cal-ev-title">' +
          escapeHtml(tit) +
          "</span></button>"
      );
    });
    if (evs.length > 4) {
      lines.push('<div class="cm-home-cal-ev-more">+' + (evs.length - 4) + "</div>");
    }
    return '<div class="cm-home-cal-evlist">' + lines.join("") + "</div>";
  }

  function buildHomeCalendarInnerHTML(y, mo) {
    var dash = ensureDashboard();
    var first = new Date(y, mo - 1, 1);
    var startPad = first.getDay();
    var lastDay = daysInMonth(y, mo);
    var today = todayYmd();
    var sel = dash.selectedDate;
    var parts = [];
    parts.push('<div class="cm-home-cal-weekdays">');
    WD.forEach(function (w) {
      parts.push('<div class="cm-home-cal-wd">' + w + "</div>");
    });
    parts.push("</div>");
    parts.push('<div class="cm-home-cal-cells">');
    var cellCount = 0;
    var i;
    for (i = 0; i < startPad; i++) {
      parts.push('<div class="cm-home-cal-cell cm-home-cal-cell--pad" aria-hidden="true"></div>');
      cellCount++;
    }
    for (var day = 1; day <= lastDay; day++) {
      var ymd = y + "-" + ymdPad2(mo) + "-" + ymdPad2(day);
      var classes = ["cm-home-cal-cell", "cm-mate-cal-cell"];
      if (ymd === sel) classes.push("is-selected");
      if (ymd === today) classes.push("is-today");
      if (isWeekendYmd(ymd)) classes.push("is-weekend");
      parts.push(
        '<div class="' +
          classes.join(" ") +
          '" data-cal-date="' +
          escapeAttr(ymd) +
          '" role="gridcell">' +
          '<button type="button" class="cm-home-cal-daybtn" data-home-action="cal-pick" data-date="' +
          escapeAttr(ymd) +
          '"><span class="cm-home-cal-day">' +
          day +
          "</span></button>" +
          buildCalendarCellEventsHtml(ymd) +
          '<div class="cm-home-cal-footer"></div></div>'
      );
      cellCount++;
    }
    while (cellCount % 7 !== 0) {
      parts.push('<div class="cm-home-cal-cell cm-home-cal-cell--pad" aria-hidden="true"></div>');
      cellCount++;
    }
    parts.push("</div>");
    parts.push(
      '<p class="cm-home-cal-legend">' +
        "일정·메모: 색 원·시간·제목 · 날짜 칸 <strong>더블클릭</strong>으로 추가</p>" +
        '<p class="cm-home-cal-legend cm-home-cal-legend--cats">' +
        CAL_EVENT_CATEGORIES.map(function (c) {
          return (
            '<span class="cm-home-cal-legcat"><span class="cm-home-cal-ev-dot" style="background:' +
            escapeHtml(c.color) +
            '"></span>' +
            escapeHtml(c.label) +
            "</span>"
          );
        }).join("") +
        "</p>"
    );
    return parts.join("");
  }

  function closeCalendarEventPopover() {
    if (els.calEvBackdrop) {
      els.calEvBackdrop.hidden = true;
      els.calEvBackdrop.setAttribute("aria-hidden", "true");
    }
    if (els.calEvPopover) els.calEvPopover.hidden = true;
    calEvPopoverAnchor = null;
    window.removeEventListener("resize", onCalEvPopoverResize);
  }

  function onCalEvPopoverResize() {
    positionCalendarEventPopover();
  }

  function positionCalendarEventPopover() {
    var pop = els.calEvPopover;
    var anchor = calEvPopoverAnchor;
    if (!pop || pop.hidden || !anchor) return;
    var r = anchor.getBoundingClientRect();
    var pr = pop.getBoundingClientRect();
    var left = r.left + r.width / 2 - pr.width / 2;
    var top = r.bottom + 10;
    var pad = 10;
    left = Math.max(pad, Math.min(left, window.innerWidth - pr.width - pad));
    top = Math.max(pad, Math.min(top, window.innerHeight - pr.height - pad));
    pop.style.left = left + "px";
    pop.style.top = top + "px";
  }

  function renderCalEvCategoryPicker(selectedId) {
    var host = document.getElementById("calEvCategoryPicker");
    var hid = document.getElementById("calEvCategory");
    if (!host || !hid) return;
    var id0 = String(selectedId || "").trim() || "class";
    if (!calendarCategoryById(id0)) id0 = "other";
    hid.value = id0;
    host.innerHTML = CAL_EVENT_CATEGORIES.map(function (c) {
      var on = c.id === id0;
      return (
        '<button type="button" class="cm-cal-ev-cat-opt' +
        (on ? " is-selected" : "") +
        '" data-cal-cat="' +
        escapeAttr(c.id) +
        '" role="option" aria-selected="' +
        (on ? "true" : "false") +
        '"><span class="cm-cal-ev-cat-dot" style="background:' +
        escapeHtml(c.color) +
        '"></span><span class="cm-cal-ev-cat-lbl">' +
        escapeHtml(c.label) +
        "</span></button>"
      );
    }).join("");
  }

  function syncCalEvAllDayUi() {
    var cb = document.getElementById("calEvAllDay");
    var wrap = document.getElementById("calEvTimeWrap");
    var stInp = document.getElementById("calEvStart");
    var etInp = document.getElementById("calEvEnd");
    if (!cb || !wrap || !stInp || !etInp) return;
    var on = !!cb.checked;
    wrap.classList.toggle("is-disabled", on);
    stInp.disabled = on;
    etInp.disabled = on;
    stInp.required = !on;
  }

  function openCalendarEventPopover(evId, ymd, anchorEl) {
    if (!els.calEvBackdrop || !els.calEvPopover || !els.calEvForm) return;
    calEvPopoverAnchor = anchorEl || null;
    var idInp = document.getElementById("calEvId");
    var dateInp = document.getElementById("calEvDate");
    var stInp = document.getElementById("calEvStart");
    var etInp = document.getElementById("calEvEnd");
    var allDayCb = document.getElementById("calEvAllDay");
    var titInp = document.getElementById("calEvTitle");
    var detInp = document.getElementById("calEvDetail");
    var titleEl = document.getElementById("calEvPopoverTitle");
    if (!idInp || !dateInp || !stInp || !etInp || !allDayCb || !titInp || !detInp) return;
    var pickCat = "class";
    if (evId) {
      var ev = null;
      var arr0 = state.dashboard.calendarEvents || [];
      for (var i = 0; i < arr0.length; i++) {
        if (arr0[i].id === evId) {
          ev = arr0[i];
          break;
        }
      }
      if (!ev) {
        toast("일정을 찾을 수 없습니다.");
        return;
      }
      pickCat = ev.categoryId;
      idInp.value = ev.id;
      dateInp.value = ev.date;
      allDayCb.checked = !!ev.allDay;
      if (ev.allDay) {
        stInp.value = "";
        etInp.value = "";
      } else {
        stInp.value = ev.startTime || "09:00";
        etInp.value = ev.endTime || "";
      }
      titInp.value = ev.title || "";
      detInp.value = ev.detail || "";
      if (els.calEvDelete) els.calEvDelete.hidden = false;
      if (titleEl) titleEl.textContent = "일정 수정";
    } else {
      idInp.value = "";
      dateInp.value = ymd || state.dashboard.selectedDate || todayYmd();
      allDayCb.checked = false;
      stInp.value = "09:00";
      etInp.value = "";
      titInp.value = "";
      detInp.value = "";
      if (els.calEvDelete) els.calEvDelete.hidden = true;
      if (titleEl) titleEl.textContent = "새 일정";
    }
    renderCalEvCategoryPicker(pickCat);
    syncCalEvAllDayUi();
    els.calEvBackdrop.hidden = false;
    els.calEvBackdrop.removeAttribute("aria-hidden");
    els.calEvPopover.hidden = false;
    requestAnimationFrame(function () {
      positionCalendarEventPopover();
      window.addEventListener("resize", onCalEvPopoverResize);
      titInp.focus();
    });
  }

  function timeStrToMin(t) {
    var p = String(t || "").split(":");
    var h = parseInt(p[0], 10);
    var m = parseInt(p[1], 10);
    if (isNaN(h) || isNaN(m)) return NaN;
    return h * 60 + m;
  }

  function handleCalEvFormSubmit(e) {
    e.preventDefault();
    var dash = ensureDashboard();
    var idInp = document.getElementById("calEvId");
    var dateInp = document.getElementById("calEvDate");
    var catHid = document.getElementById("calEvCategory");
    var stInp = document.getElementById("calEvStart");
    var etInp = document.getElementById("calEvEnd");
    var allDayCb = document.getElementById("calEvAllDay");
    var titInp = document.getElementById("calEvTitle");
    var detInp = document.getElementById("calEvDetail");
    if (!idInp || !dateInp || !catHid || !stInp || !etInp || !allDayCb || !titInp || !detInp) return;
    var date = String(dateInp.value || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      toast("날짜가 올바르지 않습니다.");
      return;
    }
    var title = String(titInp.value || "").trim();
    if (!title) {
      toast("제목을 입력하세요.");
      return;
    }
    var cat = String(catHid.value || "other");
    if (!calendarCategoryById(cat)) cat = "other";
    var allDay = !!allDayCb.checked;
    var st = "";
    var et = "";
    if (!allDay) {
      st = String(stInp.value || "").trim().slice(0, 5);
      if (!/^\d{2}:\d{2}$/.test(st)) {
        toast("시작 시간을 선택하세요.");
        return;
      }
      et = String(etInp.value || "").trim().slice(0, 5);
      if (et && !/^\d{2}:\d{2}$/.test(et)) et = "";
      if (et) {
        var a = timeStrToMin(st);
        var b = timeStrToMin(et);
        if (!isNaN(a) && !isNaN(b) && b < a) {
          toast("종료 시간은 시작 이후여야 합니다.");
          return;
        }
      }
    }
    var rec = {
      id: String(idInp.value || "").trim() || uid(),
      date: date,
      categoryId: cat,
      allDay: allDay,
      startTime: st,
      endTime: et,
      title: title.slice(0, 120),
      detail: String(detInp.value || "").trim().slice(0, 2000),
    };
    var existingId = String(idInp.value || "").trim();
    if (existingId) {
      dash.calendarEvents = dash.calendarEvents.filter(function (x) {
        return x.id !== existingId;
      });
    }
    dash.calendarEvents.push(rec);
    dash.selectedDate = date;
    dash.calendarYm = date.slice(0, 7);
    if (!persist()) {
      toast("일정을 저장하지 못했습니다.");
      return;
    }
    closeCalendarEventPopover();
    renderHome();
    toast("일정을 저장했습니다.");
  }

  function handleCalEvDelete() {
    var idInp = document.getElementById("calEvId");
    if (!idInp) return;
    var eid = String(idInp.value || "").trim();
    if (!eid) return;
    if (!confirm("이 일정을 삭제할까요?")) return;
    ensureDashboard();
    state.dashboard.calendarEvents = (state.dashboard.calendarEvents || []).filter(function (x) {
      return x.id !== eid;
    });
    persist();
    closeCalendarEventPopover();
    renderHome();
    toast("일정을 삭제했습니다.");
  }

  function handleHomeCalDblClick(e) {
    if (!e.target.closest("#homeCalendarHost")) return;
    if (e.target.closest(".cm-home-cal-ev")) return;
    var cell = e.target.closest(".cm-home-cal-cell");
    if (!cell || cell.classList.contains("cm-home-cal-cell--pad")) return;
    var ymd = cell.getAttribute("data-cal-date");
    if (!ymd) return;
    e.preventDefault();
    openCalendarEventPopover(null, ymd, cell);
  }

  function handleHomePanelClick(e) {
    var t = e.target.closest("[data-home-action]");
    if (!t) return;
    var act = t.getAttribute("data-home-action");
    var dash = ensureDashboard();
    if (act === "cal-ev-open") {
      var eid = t.getAttribute("data-cal-ev-id");
      if (eid) openCalendarEventPopover(eid, null, t);
      return;
    }
    if (act === "cal-pick") {
      var ds = t.getAttribute("data-date");
      if (ds) {
        dash.selectedDate = ds;
        dash.calendarYm = ds.slice(0, 7);
        persist();
        renderHome();
      }
    }
  }

  function bindHomeCalendarEvents() {
    var panel = document.getElementById("panel-home");
    if (!panel || panel._cmCalBound) return;
    panel._cmCalBound = true;
    panel.addEventListener("dblclick", handleHomeCalDblClick);
    panel.addEventListener("click", handleHomePanelClick);
    if (els.calEvForm) els.calEvForm.addEventListener("submit", handleCalEvFormSubmit);
    if (els.calEvCancel) els.calEvCancel.addEventListener("click", closeCalendarEventPopover);
    if (els.calEvDelete) els.calEvDelete.addEventListener("click", handleCalEvDelete);
    if (els.calEvBackdrop) els.calEvBackdrop.addEventListener("click", closeCalendarEventPopover);
    var allDayCb = document.getElementById("calEvAllDay");
    if (allDayCb) allDayCb.addEventListener("change", syncCalEvAllDayUi);
    var catPicker = document.getElementById("calEvCategoryPicker");
    if (catPicker) {
      catPicker.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-cal-cat]");
        if (!btn) return;
        renderCalEvCategoryPicker(btn.getAttribute("data-cal-cat"));
      });
    }
  }

  /* ——— 홈 ——— */
  function renderHome() {
    var greet = document.getElementById("homeGreeting");
    var dateLine = document.getElementById("homeDateLine");
    var t = (state.teacher.name || "").trim();
    if (greet) greet.textContent = t ? t + " 선생님, 좋은 하루 되세요." : "선생님, 좋은 하루 되세요.";
    var now = new Date();
    if (dateLine) {
      dateLine.textContent =
        now.getFullYear() +
        "년 " +
        (now.getMonth() + 1) +
        "월 " +
        now.getDate() +
        "일 (" +
        WD[now.getDay()] +
        ")";
    }
    renderTodayClasses();
    renderHomeCalendar();
  }

  function renderTodayClasses() {
    var ttHost = document.getElementById("homeTodayClassesHost");
    if (!ttHost) return;

    var col = todayWeekdayCol();
    if (col < 0) {
      ttHost.innerHTML = '<p class="cm-home-muted">주말에는 교사 시간표 수업이 표시되지 않습니다.</p>';
      return;
    }

    var grid = state.teacherTimetable;
    var rows = grid.rows || [];
    var html = '<table class="cm-home-today-table cm-home-today-table--horizontal"><thead><tr>';
    var anyLesson = false;
    var cellsHtml = "";
    for (var i = 0; i < 7; i++) {
      var period = String(i + 1);
      html += "<th>" + period + "교시</th>";
      var classId = timetableClassIdAt(col, period);
      cellsHtml += "<td>";
      if (!classId) {
        cellsHtml += '<span class="cm-home-muted">—</span>';
      } else {
        var c = classById(classId);
        if (!c) {
          cellsHtml += '<span class="cm-home-muted">삭제된 클래스</span>';
        } else {
          anyLesson = true;
          cellsHtml +=
            '<button type="button" class="cm-home-lesson-btn" data-home-class="' +
            escapeAttr(c.id) +
            '">' +
            homeLessonButtonInnerHtml(c) +
            "</button>";
        }
      }
      cellsHtml += "</td>";
    }
    html += "</tr></thead><tbody><tr>" + cellsHtml + "</tr></tbody></table>";
    if (!anyLesson && !rows.some(function (r) {
      return r.cells && normalizeTimetableCellToClassId(r.cells[col]);
    })) {
      ttHost.innerHTML =
        '<p class="cm-home-muted">오늘 시간표에 배정된 수업이 없습니다. 관리실에서 클래스를 선택해 주세요.</p>';
      return;
    }
    ttHost.innerHTML = html;
  }

  function renderHomeCalendar() {
    var host = document.getElementById("homeCalendarHost");
    var title = document.getElementById("homeCalTitle");
    if (!host) return;
    var dash = ensureDashboard();
    var ym = dash.calendarYm || currentYm();
    var y = parseInt(ym.split("-")[0], 10);
    var mo = parseInt(ym.split("-")[1], 10);
    if (isNaN(y) || isNaN(mo)) {
      y = new Date().getFullYear();
      mo = new Date().getMonth() + 1;
    }
    if (title) title.textContent = y + "년 " + mo + "월";
    host.innerHTML = buildHomeCalendarInnerHTML(y, mo);
  }

  /* ——— 관리실 ——— */
  function renderOffice() {
    var t = state.teacher;
    if (els.teacherSchool) els.teacherSchool.value = t.school || "";
    if (els.teacherName) els.teacherName.value = t.name || "";
    if (RT) {
      fillOptionSelect(els.teacherSubject, RT.teacherSubjects, t.subject || "");
      fillOptionSelect(els.classArea, RT.classAreas, "");
      fillOptionSelect(els.editClassArea, RT.classAreas, "");
    }
    fillAllRosterClassSelects();
    renderTimetableEditor();
    renderStorageStatus();
  }

  /* ——— 클래스 관리 ——— */
  function fillAllRosterClassSelects(preferredId) {
    var id = preferredId || ui.reviewClassId || ui.portfolioClassId;
    fillClassSelect(els.officeRosterClassSelect, id);
  }

  function renderClasses() {
    renderClassList();
    syncClassStudentDetailPanel();
  }

  function hideClassStudentDetail() {
    if (!els.classStudentDetailCard) return;
    els.classStudentDetailCard.hidden = true;
    els.classStudentDetailCard.setAttribute("aria-hidden", "true");
    els.classStudentDetailCard.classList.remove("is-open");
  }

  function showClassStudentDetailCard() {
    if (!els.classStudentDetailCard) return;
    els.classStudentDetailCard.hidden = false;
    els.classStudentDetailCard.setAttribute("aria-hidden", "false");
    els.classStudentDetailCard.classList.add("is-open");
  }

  function selectedClassDetailId() {
    return ui.selectedClassDetailId;
  }

  function activateClassDetailPanel(panel) {
    ui.classDetailPanel = panel || "roster";
    var card = els.classStudentDetailCard;
    if (!card) return;
    card.querySelectorAll(".cm-roster-index-tab[data-class-detail-panel]").forEach(function (btn) {
      var on = btn.getAttribute("data-class-detail-panel") === ui.classDetailPanel;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    card.querySelectorAll(".cm-roster-section[data-class-detail-panel]").forEach(function (pane) {
      var on = pane.getAttribute("data-class-detail-panel") === ui.classDetailPanel;
      pane.hidden = !on;
    });
    renderClassDetailActivePanel();
  }

  function renderClassDetailActivePanel() {
    var classId = selectedClassDetailId();
    if (!classId) return;
    switch (ui.classDetailPanel) {
      case "roster":
        renderClassDetailRoster(classId);
        break;
      case "attendance":
        renderClassDetailAttendance(classId);
        break;
      case "performance":
        renderClassDetailPerformance(classId);
        break;
      case "individual":
        renderClassDetailIndividual(classId);
        break;
      case "review":
        renderClassDetailReview(classId);
        break;
      default:
        renderClassDetailRoster(classId);
    }
  }

  function addStudentToClass(classId, no, name) {
    var data = classDataFor(classId);
    if (!data) return null;
    var studentName = String(name || "").trim();
    if (!studentName) return null;
    var c = classById(classId);
    var student = {
      id: uid(),
      grade: c ? String(c.grade || "").trim() : "",
      classNum: c ? String(c.classNum || "").trim() : "",
      no: String(no || "").trim(),
      name: studentName,
      career: "",
      notes: "",
    };
    data.students.push(student);
    persist();
    return student;
  }

  function openAddStudentModal(classId) {
    if (els.addStudentClassId) els.addStudentClassId.value = classId || "";
    if (els.addStudentNo) els.addStudentNo.value = "";
    if (els.addStudentName) els.addStudentName.value = "";
    openModal("addStudentModal");
    if (els.addStudentName) {
      requestAnimationFrame(function () {
        els.addStudentName.focus();
      });
    }
  }

  function deleteStudentFromClass(classId, studentId) {
    var data = classDataFor(classId);
    if (!data || !studentId) return;
    data.students = data.students.filter(function (s) {
      return s.id !== studentId;
    });
    data.artifacts = data.artifacts.filter(function (a) {
      return a.studentId !== studentId;
    });
    data.surveyResponses = data.surveyResponses.filter(function (r) {
      return r.studentId !== studentId;
    });
    data.observations = data.observations.filter(function (o) {
      return o.studentId !== studentId;
    });
    if (data.portfolioGenerated && data.portfolioGenerated[studentId]) {
      delete data.portfolioGenerated[studentId];
    }
    if (data.structuredEval && data.structuredEval[studentId]) {
      delete data.structuredEval[studentId];
    }
    if (data.perfUploads) {
      Object.keys(data.perfUploads).forEach(function (aid) {
        var up = data.perfUploads[aid];
        if (!up) return;
        if (Array.isArray(up.segments)) {
          up.segments = up.segments.filter(function (seg) {
            return seg.studentId !== studentId;
          });
        }
        if (up.grades && up.grades[studentId]) {
          delete up.grades[studentId];
        }
      });
    }
    if (data.activityRecords) {
      Object.keys(data.activityRecords).forEach(function (actId) {
        if (data.activityRecords[actId] && data.activityRecords[actId][studentId]) {
          delete data.activityRecords[actId][studentId];
        }
      });
    }
    if (data.activityBulkUploads) {
      Object.keys(data.activityBulkUploads).forEach(function (actId) {
        var up = data.activityBulkUploads[actId];
        if (up && Array.isArray(up.segments)) {
          up.segments = up.segments.filter(function (seg) {
            return seg.studentId !== studentId;
          });
        }
      });
    }
    if (data.attendance) {
      Object.keys(data.attendance).forEach(function (monthKey) {
        if (data.attendance[monthKey] && data.attendance[monthKey][studentId]) {
          delete data.attendance[monthKey][studentId];
        }
      });
    }
    persist();
  }

  function saveStudentField(classId, studentId, field, value) {
    var s = studentById(classId, studentId);
    if (!s || (field !== "no" && field !== "name" && field !== "career" && field !== "notes" && field !== "grade" && field !== "classNum")) return;
    s[field] = String(value || "").trim();
    persist();
  }

  function attendanceWeekdaysInMonth(monthKey) {
    var p = monthKey.split("-");
    var y = parseInt(p[0], 10);
    var m = parseInt(p[1], 10) - 1;
    var total = daysInMonthKey(monthKey);
    var days = [];
    for (var d = 1; d <= total; d++) {
      var wd = new Date(y, m, d).getDay();
      if (wd === 0 || wd === 6) continue;
      days.push(d);
    }
    return days;
  }

  function isAttendanceAbsent(val) {
    return val === "/" || val === "결";
  }

  function isTodayAttendanceDay(monthKey, day) {
    var now = new Date();
    var p = monthKey.split("-");
    return (
      parseInt(p[0], 10) === now.getFullYear() &&
      parseInt(p[1], 10) === now.getMonth() + 1 &&
      day === now.getDate()
    );
  }

  function attendanceTodayClass(monthKey, day) {
    return isTodayAttendanceDay(monthKey, day) ? " is-today" : "";
  }

  /** 학생 5명 단위로 행 배경 구분 (0–4명 흰색, 5–9명 회색, …) */
  function attendanceRowBandClass(rowIndex) {
    return Math.floor(rowIndex / 5) % 2 === 1 ? " is-att-row-shade" : "";
  }

  function toggleAttendanceAbsent(classId, monthKey, studentId, day) {
    var data = classDataFor(classId);
    if (!data) return;
    var cur = getAttendanceCell(data, monthKey, studentId, day);
    setAttendanceCell(data, monthKey, studentId, day, isAttendanceAbsent(cur) ? "" : "/");
  }

  function getAttendanceCell(data, monthKey, studentId, day) {
    if (!data.attendance[monthKey]) data.attendance[monthKey] = {};
    if (!data.attendance[monthKey][studentId]) data.attendance[monthKey][studentId] = {};
    return data.attendance[monthKey][studentId][String(day)] || "";
  }

  function setAttendanceCell(data, monthKey, studentId, day, val) {
    if (!data.attendance[monthKey]) data.attendance[monthKey] = {};
    if (!data.attendance[monthKey][studentId]) data.attendance[monthKey][studentId] = {};
    data.attendance[monthKey][studentId][String(day)] = val;
    persist();
  }

  var ATTENDANCE_CONFIRMED_KEY = "_confirmed";

  function getAttendanceConfirmedMap(data, monthKey) {
    if (!data.attendance[monthKey]) data.attendance[monthKey] = {};
    if (!data.attendance[monthKey][ATTENDANCE_CONFIRMED_KEY]) {
      data.attendance[monthKey][ATTENDANCE_CONFIRMED_KEY] = {};
    }
    return data.attendance[monthKey][ATTENDANCE_CONFIRMED_KEY];
  }

  function isAttendanceDayConfirmed(data, monthKey, day) {
    var map = data.attendance[monthKey] && data.attendance[monthKey][ATTENDANCE_CONFIRMED_KEY];
    return !!(map && map[String(day)]);
  }

  function setAttendanceDayConfirmed(data, monthKey, day, confirmed) {
    var map = getAttendanceConfirmedMap(data, monthKey);
    if (confirmed) map[String(day)] = true;
    else delete map[String(day)];
    persist();
  }

  function renderClassDetailRoster(classId) {
    var host = document.getElementById("classDetailPanelRoster");
    if (!host) return;
    var list = studentsSorted(classId);
    var toolbar =
      '<div class="cm-mate-roster-toolbar"><button type="button" class="primary-btn" id="btnClassDetailAddStudent">학생 추가</button></div>';
    if (!list.length) {
      host.innerHTML =
        toolbar +
        '<p class="cm-empty-hint">등록된 학생이 없습니다. 위 버튼으로 추가하거나, 관리실에서 명단을 올려 주세요.</p>';
      return;
    }
    var html =
      toolbar +
      '<div class="data-table data-table--roster cm-mate-class-roster-table" role="region" aria-label="학생 명단"><table><thead><tr>' +
      studentTableHeadHtml('<th>희망진로</th><th>특이사항</th><th class="col-roster-del" aria-label="학생 삭제"></th>') +
      "</tr></thead><tbody>";
    list.forEach(function (s) {
      html +=
        "<tr data-student-id=\"" +
        escapeAttr(s.id) +
        '"><td><input type="text" class="school-filter-select cm-input-text cm-mate-roster-input cm-mate-roster-input--grade" data-student-field="grade" data-student-id="' +
        escapeAttr(s.id) +
        '" value="' +
        escapeAttr(s.grade || "") +
        '" maxlength="10" placeholder="학년" /></td><td><input type="text" class="school-filter-select cm-input-text cm-mate-roster-input cm-mate-roster-input--class" data-student-field="classNum" data-student-id="' +
        escapeAttr(s.id) +
        '" value="' +
        escapeAttr(s.classNum || "") +
        '" maxlength="10" placeholder="반" /></td><td><input type="text" class="school-filter-select cm-input-text cm-mate-roster-input cm-mate-roster-input--no" data-student-field="no" data-student-id="' +
        escapeAttr(s.id) +
        '" value="' +
        escapeAttr(s.no || "") +
        '" maxlength="20" placeholder="번호" /></td><td><input type="text" class="school-filter-select cm-input-text cm-mate-roster-input cm-mate-roster-input--name" data-student-field="name" data-student-id="' +
        escapeAttr(s.id) +
        '" value="' +
        escapeAttr(s.name || "") +
        '" maxlength="40" placeholder="성명" /></td><td><input type="text" class="school-filter-select cm-input-text cm-mate-roster-input" data-student-field="career" data-student-id="' +
        escapeAttr(s.id) +
        '" value="' +
        escapeAttr(s.career || "") +
        '" maxlength="200" placeholder="희망 진로" /></td><td><input type="text" class="school-filter-select cm-input-text cm-mate-roster-input" data-student-field="notes" data-student-id="' +
        escapeAttr(s.id) +
        '" value="' +
        escapeAttr(s.notes || "") +
        '" maxlength="500" placeholder="특이사항" /></td><td class="col-roster-del"><button type="button" class="btn-roster-trash" data-student-del="' +
        escapeAttr(s.id) +
        '" aria-label="학생 삭제" title="학생 삭제">🗑</button></td></tr>';
    });
    html += "</tbody></table></div>";
    host.innerHTML = html;
  }

  function renderClassDetailAttendance(classId) {
    var host = document.getElementById("classDetailPanelAttendance");
    if (!host) return;
    var data = classDataFor(classId);
    var list = studentsSorted(classId);
    if (!ui.classDetailAttendanceMonth) ui.classDetailAttendanceMonth = currentMonthKey();
    var monthKey = ui.classDetailAttendanceMonth;
    var weekdays = attendanceWeekdaysInMonth(monthKey);
    if (!list.length) {
      host.innerHTML = '<p class="cm-empty-hint">등록된 학생이 없습니다.</p>';
      return;
    }
    var html =
      '<div class="cm-mate-att-toolbar"><label class="cm-mate-att-month-label"><input type="month" class="school-filter-select" id="classDetailAttendanceMonth" value="' +
      escapeAttr(monthKey) +
      '" /></label></div>';
    html +=
      '<div class="cm-mate-att-scroll" data-att-day-count="' +
      weekdays.length +
      '"><table class="cm-mate-att-table"><colgroup><col class="cm-att-col-grade" /><col class="cm-att-col-class" /><col class="cm-att-col-no" /><col class="cm-att-col-name" />';
    weekdays.forEach(function () {
      html += '<col class="cm-att-col-day" />';
    });
    html += '</colgroup><thead><tr>';
    html +=
      '<th class="cm-mate-att-sticky cm-mate-att-sticky--grade">학년</th><th class="cm-mate-att-sticky cm-mate-att-sticky--class">반</th><th class="cm-mate-att-sticky cm-mate-att-sticky--no">번호</th><th class="cm-mate-att-sticky cm-mate-att-name">성명</th>';
    weekdays.forEach(function (day) {
      html += '<th class="' + attendanceTodayClass(monthKey, day).trim() + '">' + day + "</th>";
    });
    html += "</tr></thead><tbody>";
    list.forEach(function (s, rowIdx) {
      html +=
        '<tr class="cm-mate-att-student-row' +
        attendanceRowBandClass(rowIdx) +
        '">';
      var pAtt = studentRosterParts(s, classId);
      html +=
        '<td class="cm-mate-att-sticky cm-mate-att-sticky--grade">' +
        escapeHtml(pAtt.grade || "—") +
        '</td><td class="cm-mate-att-sticky cm-mate-att-sticky--class">' +
        escapeHtml(pAtt.classNum || "—") +
        '</td><td class="cm-mate-att-sticky cm-mate-att-sticky--no">' +
        escapeHtml(pAtt.no || "—") +
        '</td><td class="cm-mate-att-sticky cm-mate-att-name">' +
        escapeHtml(pAtt.nameText) +
        "</td>";
      weekdays.forEach(function (day) {
        var val = getAttendanceCell(data, monthKey, s.id, day);
        var absent = isAttendanceAbsent(val);
        var cls =
          "cm-mate-att-cell" +
          (absent ? " is-absent" : "") +
          attendanceTodayClass(monthKey, day);
        html +=
          '<td class="' +
          cls +
          '" role="button" tabindex="0" aria-label="' +
          escapeAttr(day + "일 " + (absent ? "결석" : "출석")) +
          '" data-att-day="' +
          day +
          '" data-att-student="' +
          escapeAttr(s.id) +
          '"><span class="cm-mate-att-slash" aria-hidden="true">/</span></td>';
      });
      html += "</tr>";
    });
    html +=
      '<tr class="cm-mate-att-confirm-row"><td class="cm-mate-att-sticky cm-mate-att-confirm-label" colspan="4">출결 확인</td>';
    weekdays.forEach(function (day) {
      var confirmed = isAttendanceDayConfirmed(data, monthKey, day);
      var confirmCls = "cm-mate-att-confirm-cell" + attendanceTodayClass(monthKey, day);
      html +=
        '<td class="' +
        confirmCls +
        '"><label class="cm-mate-att-confirm-check"><input type="checkbox" data-att-confirm-day="' +
        day +
        '"' +
        (confirmed ? " checked" : "") +
        ' aria-label="' +
        escapeAttr(day + "일 출결 확인") +
        '" /></label></td>';
    });
    html += "</tr></tbody></table></div>";
    host.innerHTML = html;
  }

  function normalizePerfUpload(upload) {
    if (!upload) return upload;
    if (!Array.isArray(upload.segments)) upload.segments = [];
    if (!upload.grades || typeof upload.grades !== "object") upload.grades = {};
    return upload;
  }

  function getPerfGrade(upload, studentId) {
    if (!upload) return { score: "", rating: "" };
    var up = normalizePerfUpload(upload);
    if (!up.grades[studentId]) return { score: "", rating: "" };
    var g = up.grades[studentId];
    return {
      score: g.score != null && g.score !== "" ? String(g.score) : "",
      rating: g.rating ? String(g.rating) : "",
    };
  }

  function savePerfGrade(classId, assessmentId, studentId, patch) {
    var data = classDataFor(classId);
    if (!data || !assessmentId || !studentId) return;
    if (!data.perfUploads) data.perfUploads = {};
    if (!data.perfUploads[assessmentId]) {
      data.perfUploads[assessmentId] = {
        fileName: "",
        fileMime: "",
        totalPages: 0,
        segments: [],
        grades: {},
        updatedAt: new Date().toISOString(),
      };
    }
    var upload = normalizePerfUpload(data.perfUploads[assessmentId]);
    if (!upload.grades[studentId]) {
      upload.grades[studentId] = { score: "", rating: "", updatedAt: "" };
    }
    if (patch.score !== undefined) {
      var scoreVal = patch.score;
      upload.grades[studentId].score = scoreVal === "" || scoreVal == null ? "" : Number(scoreVal);
    }
    if (patch.rating !== undefined) {
      upload.grades[studentId].rating = patch.rating || "";
    }
    upload.grades[studentId].updatedAt = new Date().toISOString();
    data.perfUploads[assessmentId] = upload;
    persist();
  }

  function perfRatingInputFromTarget(target) {
    if (!target) return null;
    var inp = target.closest("[data-class-detail-perf-rating]");
    if (inp) return inp;
    var label = target.closest(".cm-perf-rating-opt");
    return label ? label.querySelector("[data-class-detail-perf-rating]") : null;
  }

  function renderClassDetailPerfRatingRadios(assessmentId, studentId, currentRating) {
    var name = "cd_perf_r_" + assessmentId + "_" + studentId;
    var html = '<div class="cm-perf-rating-scale" role="radiogroup" aria-label="결과물 평가">';
    PERF_RATINGS.forEach(function (r) {
      html +=
        '<label class="cm-perf-rating-opt"><input type="radio" name="' +
        escapeAttr(name) +
        '" value="' +
        escapeAttr(r.value) +
        '"' +
        (currentRating === r.value ? " checked" : "") +
        ' data-class-detail-perf-rating data-student-id="' +
        escapeAttr(studentId) +
        '" />' +
        escapeHtml(r.label) +
        "</label>";
    });
    html += "</div>";
    return html;
  }

  function renderClassDetailPerformance(classId) {
    var host = document.getElementById("classDetailPanelPerformance");
    if (!host) return;
    var c = classById(classId);
    var subject = c ? (c.subject || "").trim() : "";
    if (!subject) {
      host.innerHTML = '<p class="cm-empty-hint">클래스에 과목이 설정되어 있지 않습니다.</p>';
      return;
    }

    var assessments = subjectAssessments(subject);
    var aid = ui.classDetailPerfAssessmentId;
    if (aid && !assessments.some(function (a) {
      return a.id === aid;
    })) {
      aid = ui.classDetailPerfAssessmentId = null;
    }
    if (!aid && assessments.length) aid = ui.classDetailPerfAssessmentId = assessments[0].id;

    var html = '<div class="cm-class-detail-perf">';
    html += '<div class="cm-class-detail-perf-head">';
    html +=
      '<label class="school-filter-field cm-class-detail-perf-pick"><span class="school-filter-label">수행평가</span><select class="school-filter-select cm-input-text" id="classDetailPerfAssessmentSelect">';
    if (!assessments.length) {
      html += '<option value="">개설된 수행평가 없음</option>';
    } else {
      assessments.forEach(function (a) {
        html +=
          '<option value="' +
          escapeAttr(a.id) +
          '"' +
          (a.id === aid ? " selected" : "") +
          ">" +
          escapeHtml(a.title) +
          " (만점 " +
          a.maxScore +
          ")</option>";
      });
    }
    html += "</select></label>";
    html +=
      '<p class="cm-settings-note">PDF 업로드·쪽수 배분은 <strong>수행평가 관리</strong> 탭에서 합니다.</p></div>';

    if (!assessments.length) {
      html +=
        '<p class="cm-empty-hint">과목 「' +
        escapeHtml(subject) +
        "」 수행평가를 <strong>수행평가</strong> 탭에서 먼저 개설하세요.</p>";
    } else if (!aid) {
      html += '<p class="cm-empty-hint">수행평가를 선택하세요.</p>';
    } else {
      var assessment = assessments.find(function (a) {
        return a.id === aid;
      });
      var students = studentsSorted(classId);
      var data = classDataFor(classId);
      var upload = normalizePerfUpload(getPerfUpload(data, aid));
      var hasPdf = hasPdfStored(upload);

      if (assessment && assessment.description) {
        html += '<p class="cm-class-detail-perf-desc">' + escapeHtml(assessment.description) + "</p>";
      }

      if (!students.length) {
        html += '<p class="cm-empty-hint">학생 명단을 먼저 등록하세요.</p>';
      } else {
        if (!hasPdf) {
          html +=
            '<p class="cm-empty-hint">이 클래스·수행평가에 PDF가 없습니다. 수행평가 탭에서 업로드·쪽수 배분 후 미리보기할 수 있습니다.</p>';
        }
        html += '<div class="cm-mate-perf-page-table-wrap"><table class="cm-class-detail-perf-table"><thead><tr>';
        html += studentTableHeadHtml("<th>PDF</th><th>점수</th><th>결과물 평가</th>") + "</tr></thead><tbody>";
        var maxScore = assessment ? assessment.maxScore : 100;
        students.forEach(function (s) {
          var seg = segmentForStudent(upload, s.id);
          var hasRange = seg.startPage && seg.endPage;
          var grade = getPerfGrade(upload, s.id);
          html +=
            '<tr data-class-detail-perf-row="' +
            escapeAttr(s.id) +
            '">' +
            studentTableCellsHtml(s, classId) +
            '<td><button type="button" class="btn-secondary cm-perf-preview-btn" data-class-detail-perf-preview="' +
            escapeAttr(s.id) +
            '"' +
            (!hasPdf || !hasRange ? " disabled" : "") +
            ">미리보기</button></td><td>" +
            '<input type="number" class="school-filter-select cm-input-text cm-class-detail-perf-score" min="0" max="' +
            maxScore +
            '" step="1" placeholder="0~' +
            maxScore +
            '" value="' +
            escapeAttr(grade.score) +
            '" data-class-detail-perf-score data-student-id="' +
            escapeAttr(s.id) +
            '" /></td><td>' +
            renderClassDetailPerfRatingRadios(aid, s.id, grade.rating) +
            "</td></tr>";
        });
        html += "</tbody></table></div>";
      }
    }
    html += "</div>";
    host.innerHTML = html;
  }

  function saveArtifactFieldsForTask(classId, taskId, studentId, patch) {
    var data = classDataFor(classId);
    if (!data) return;
    var row = artifactFor(classId, taskId, studentId);
    if (!row) {
      row = {
        id: uid(),
        taskId: taskId,
        studentId: studentId,
        description: "",
        fileName: "",
        fileMime: "",
        fileData: "",
        observation: "",
        updatedAt: "",
      };
      data.artifacts.push(row);
    }
    Object.keys(patch).forEach(function (k) {
      row[k] = patch[k];
    });
    row.updatedAt = new Date().toISOString();
    persist();
  }

  function renderClassDetailIndividual(classId) {
    var host = document.getElementById("classDetailPanelIndividual");
    if (!host) return;
    var data = classDataFor(classId);
    var students = studentsSorted(classId);
    var obs = (data.observations || []).slice().sort(function (a, b) {
      return String(b.createdAt).localeCompare(String(a.createdAt));
    });
    var html = '<div class="cm-mate-obs-form eval-block">';
    if (!students.length) {
      html += '<p class="cm-empty-hint">학생 명단을 먼저 등록하세요.</p>';
    } else {
      html +=
        '<label class="school-filter-field cm-mate-obs-form-row"><span class="school-filter-label">학생</span><select class="school-filter-select cm-input-text" id="classDetailObsStudent">' +
        students
          .map(function (s) {
            return (
              '<option value="' +
              escapeAttr(s.id) +
              '">' +
              escapeHtml(studentLabel(s, classId)) +
              "</option>"
            );
          })
          .join("") +
        '</select></label><label class="school-filter-field"><span class="school-filter-label">관찰 내용</span><textarea class="school-filter-select cm-input-text" id="classDetailObsBody" rows="4" maxlength="2000" placeholder="수업 중 보인 모습, 발언, 태도 등을 기록하세요."></textarea></label><div class="cm-form-actions"><button type="button" class="primary-btn" id="classDetailObsAdd">기록 추가</button></div>';
    }
    html += "</div>";
    html += '<div class="cm-mate-obs-list">';
    if (!obs.length) {
      html += '<p class="cm-empty-hint">아직 기록이 없습니다.</p>';
    } else {
      html += '<ul class="cm-mate-obs-items">';
      obs.forEach(function (o) {
        var st = studentById(classId, o.studentId);
        var when = o.createdAt ? new Date(o.createdAt).toLocaleString("ko-KR") : "";
        html +=
          '<li class="cm-mate-obs-item"><div class="cm-mate-obs-item__meta"><strong>' +
          escapeHtml(st ? studentLabel(st, classId) : "학생") +
          "</strong><span>" +
          escapeHtml(when) +
          '</span><button type="button" class="btn-danger" data-obs-del="' +
          escapeAttr(o.id) +
          '">삭제</button></div><p class="cm-mate-obs-item__body">' +
          escapeHtml(o.body || "") +
          "</p></li>";
      });
      html += "</ul>";
    }
    html += "</div>";
    host.innerHTML = html;
  }

  function renderClassDetailReview(classId) {
    var host = document.getElementById("classDetailPanelReview");
    if (!host) return;
    var area = classAreaOf(classId);
    var students = studentsSorted(classId);
    if (!classDataFor(classId)) {
      host.innerHTML = '<p class="cm-empty-hint">데이터를 불러올 수 없습니다.</p>';
      return;
    }
    if (!area) {
      host.innerHTML = '<p class="cm-empty-hint">클래스 개설 시 영역을 선택해 주세요.</p>';
      return;
    }
    if (!isStructuredReviewArea(area)) {
      host.innerHTML = structuredReviewComingSoonHtml(area);
      return;
    }
    if (!students.length) {
      host.innerHTML = '<p class="cm-empty-hint">학생 명단을 먼저 등록하세요.</p>';
      return;
    }
    host.innerHTML =
      '<div class="cm-mate-structured-review">' +
      '<label class="school-filter-field">학생 <select class="school-filter-select cm-input-text" id="classDetailReviewStudent">' +
      students
        .map(function (s) {
          return (
            '<option value="' +
            escapeAttr(s.id) +
            '">' +
            escapeHtml(studentLabel(s, classId)) +
            "</option>"
          );
        })
        .join("") +
      '</select></label><div id="classDetailStructuredReviewForm"></div>' +
      '<div class="cm-form-actions cm-mate-review-save-row"><button type="button" class="primary-btn" id="classDetailStructuredReviewSave">총평 저장</button>' +
      '<button type="button" class="btn-secondary" id="classDetailStructuredReviewNext">다음 학생</button>' +
      '<button type="button" class="btn-secondary" id="classDetailStructuredReviewReset">초기화</button></div></div>';
    var sel = document.getElementById("classDetailReviewStudent");
    var formHost = document.getElementById("classDetailStructuredReviewForm");
    renderStructuredReviewForm(formHost, classId, sel ? sel.value : "");
    if (sel) {
      sel.onchange = function () {
        renderStructuredReviewForm(formHost, classId, sel.value);
      };
    }
  }

  /** 클래스 상세 카드: selectedClassDetailId가 있을 때만 표시 */
  function syncClassStudentDetailPanel() {
    var id = ui.selectedClassDetailId;
    if (!id || !classById(id)) {
      ui.selectedClassDetailId = null;
      hideClassStudentDetail();
      return;
    }
    var c = classById(id);
    showClassStudentDetailCard();
    var tabRoster = document.getElementById("classDetailTabRoster");
    if (tabRoster) tabRoster.textContent = classDetailTabLabel(c);
    if (!ui.classDetailAttendanceMonth) ui.classDetailAttendanceMonth = currentMonthKey();
    activateClassDetailPanel(ui.classDetailPanel);
  }

  function toggleClassStudentDetail(classId) {
    if (!classId) return;
    if (ui.selectedClassDetailId === classId) {
      ui.selectedClassDetailId = null;
    } else {
      ui.selectedClassDetailId = classId;
      ui.classDetailPerfAssessmentId = null;
    }
    syncClassStudentDetailPanel();
    renderClassList();
    if (ui.selectedClassDetailId && els.classStudentDetailCard) {
      requestAnimationFrame(function () {
        els.classStudentDetailCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
  }

  function bindClassStudentDetailEvents() {
    var card = els.classStudentDetailCard;
    if (!card || card._cmDetailBound) return;
    card._cmDetailBound = true;

    card.addEventListener(
      "mousedown",
      function (e) {
        var ratingInp = perfRatingInputFromTarget(e.target);
        if (ratingInp) {
          ratingInp.dataset.perfRatingWasChecked = ratingInp.checked ? "1" : "0";
        }
      },
      true
    );

    card.addEventListener("click", function (e) {
      var classId = selectedClassDetailId();
      if (!classId) return;

      var ratingInp = perfRatingInputFromTarget(e.target);
      if (ratingInp && ratingInp.dataset.perfRatingWasChecked === "1") {
        ratingInp.checked = false;
        delete ratingInp.dataset.perfRatingWasChecked;
        var clearAid = ui.classDetailPerfAssessmentId;
        var clearSid = ratingInp.getAttribute("data-student-id");
        if (clearAid && clearSid) {
          savePerfGrade(classId, clearAid, clearSid, { rating: "" });
        }
        return;
      }

      var tabBtn = e.target.closest(".cm-roster-index-tab[data-class-detail-panel]");
      if (tabBtn) {
        activateClassDetailPanel(tabBtn.getAttribute("data-class-detail-panel"));
        return;
      }

      if (e.target.id === "btnClassDetailAddStudent") {
        openAddStudentModal(classId);
        return;
      }

      var delSt = e.target.closest("[data-student-del]");
      if (delSt) {
        var sid = delSt.getAttribute("data-student-del");
        var st = studentById(classId, sid);
        if (!st || !confirm("「" + st.name + "」 학생을 명단에서 삭제할까요? 관련 기록도 함께 삭제됩니다.")) return;
        deleteStudentFromClass(classId, sid);
        toast("삭제했습니다.");
        renderClassDetailActivePanel();
        renderClassList();
        return;
      }

      var perfPreviewBtn = e.target.closest("[data-class-detail-perf-preview]");
      if (perfPreviewBtn && !perfPreviewBtn.disabled) {
        var aidPrev = ui.classDetailPerfAssessmentId;
        if (!aidPrev) {
          toast("수행평가를 선택하세요.");
          return;
        }
        openPerfStudentPreview(perfPreviewBtn.getAttribute("data-class-detail-perf-preview"), classId, aidPrev);
        return;
      }

      if (e.target.id === "classDetailStructuredReviewSave") {
        var revSel = document.getElementById("classDetailReviewStudent");
        var revSid = revSel ? revSel.value : "";
        var specs = reviewSpecsForArea(classAreaOf(classId));
        var dataRev = classDataFor(classId);
        if (!revSid || !specs || !dataRev) return;
        var formRoot = document.getElementById("classDetailStructuredReviewForm");
        saveStructuredEvalFromDom(dataRev, revSid, specs, formRoot);
        toast("총평을 저장했습니다.");
        return;
      }

      if (e.target.id === "classDetailStructuredReviewNext") {
        var revSelNext = document.getElementById("classDetailReviewStudent");
        var revSidNext = revSelNext ? revSelNext.value : "";
        var nextSid = nextStudentIdAfter(classId, revSidNext);
        if (!nextSid) {
          toast("마지막 학생입니다.");
          return;
        }
        revSelNext.value = nextSid;
        renderStructuredReviewForm(document.getElementById("classDetailStructuredReviewForm"), classId, nextSid);
        return;
      }

      if (e.target.id === "classDetailStructuredReviewReset") {
        var revSelReset = document.getElementById("classDetailReviewStudent");
        var revSidReset = revSelReset ? revSelReset.value : "";
        if (!revSidReset) return;
        var stReset = studentById(classId, revSidReset);
        var resetName = stReset ? stReset.name : "선택한 학생";
        if (!confirm("「" + resetName + "」 학생의 총평 입력(점수·기재·종합의견)을 모두 지울까요?")) return;
        if (!resetStructuredEvalForStudent(classId, revSidReset)) return;
        var formRootReset = document.getElementById("classDetailStructuredReviewForm");
        renderStructuredReviewForm(formRootReset, classId, revSidReset);
        toast("총평을 초기화했습니다.");
        return;
      }

      var obsDelBtn = e.target.closest("[data-obs-del]");
      if (obsDelBtn) {
        var obsDel = obsDelBtn.getAttribute("data-obs-del");
        var dataO = classDataFor(classId);
        dataO.observations = dataO.observations.filter(function (o) {
          return o.id !== obsDel;
        });
        persist();
        renderClassDetailIndividual(classId);
        return;
      }

      if (e.target.id === "classDetailObsAdd") {
        var obsBody = document.getElementById("classDetailObsBody");
        var obsSel = document.getElementById("classDetailObsStudent");
        var body = obsBody ? obsBody.value.trim() : "";
        var obsSid = obsSel ? obsSel.value : "";
        if (!body) {
          toast("기록 내용을 입력하세요.");
          return;
        }
        if (!obsSid) return;
        var dataObs = classDataFor(classId);
        dataObs.observations.push({
          id: uid(),
          studentId: obsSid,
          body: body,
          createdAt: new Date().toISOString(),
        });
        if (obsBody) obsBody.value = "";
        persist();
        toast("기록했습니다.");
        renderClassDetailIndividual(classId);
        return;
      }

    });

    card.addEventListener(
      "change",
      function (e) {
        var classId = selectedClassDetailId();
        if (!classId) return;
        if (e.target.id === "classDetailAttendanceMonth") {
          ui.classDetailAttendanceMonth = e.target.value || currentMonthKey();
          renderClassDetailAttendance(classId);
          return;
        }
        if (e.target.id === "classDetailPerfAssessmentSelect") {
          ui.classDetailPerfAssessmentId = e.target.value || null;
          renderClassDetailPerformance(classId);
          return;
        }
        if (e.target.hasAttribute("data-class-detail-perf-rating") && e.target.checked) {
          var ratingAid = ui.classDetailPerfAssessmentId;
          var ratingSid = e.target.getAttribute("data-student-id");
          if (ratingAid && ratingSid) {
            savePerfGrade(classId, ratingAid, ratingSid, { rating: e.target.value });
          }
          return;
        }
        var confirmDay = e.target.getAttribute("data-att-confirm-day");
        if (confirmDay && e.target.type === "checkbox") {
          var data = classDataFor(classId);
          if (!data) return;
          var monthKey = ui.classDetailAttendanceMonth || currentMonthKey();
          setAttendanceDayConfirmed(data, monthKey, confirmDay, e.target.checked);
        }
      },
      true
    );

    card.addEventListener("click", function (e) {
      var classId = selectedClassDetailId();
      if (!classId) return;
      var attCell = e.target.closest(".cm-mate-att-cell[data-att-day]");
      if (!attCell || !attCell.closest("#classDetailPanelAttendance")) return;
      var monthKey = ui.classDetailAttendanceMonth || currentMonthKey();
      toggleAttendanceAbsent(
        classId,
        monthKey,
        attCell.getAttribute("data-att-student"),
        attCell.getAttribute("data-att-day")
      );
      renderClassDetailAttendance(classId);
    });

    card.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var classId = selectedClassDetailId();
      if (!classId) return;
      var attCell = e.target.closest(".cm-mate-att-cell[data-att-day]");
      if (!attCell || !attCell.closest("#classDetailPanelAttendance")) return;
      e.preventDefault();
      var monthKey = ui.classDetailAttendanceMonth || currentMonthKey();
      toggleAttendanceAbsent(
        classId,
        monthKey,
        attCell.getAttribute("data-att-student"),
        attCell.getAttribute("data-att-day")
      );
      renderClassDetailAttendance(classId);
    });

    card.addEventListener(
      "blur",
      function (e) {
        var classId = selectedClassDetailId();
        if (!classId) return;
        var scoreInp = e.target.closest("[data-class-detail-perf-score]");
        if (scoreInp) {
          var scoreAid = ui.classDetailPerfAssessmentId;
          var scoreSid = scoreInp.getAttribute("data-student-id");
          if (!scoreAid || !scoreSid) return;
          var cScore = classById(classId);
          var assessment = subjectAssessments(cScore ? (cScore.subject || "").trim() : "").find(function (a) {
            return a.id === scoreAid;
          });
          var maxScore = assessment ? assessment.maxScore : 100;
          var raw = scoreInp.value.trim();
          if (!raw) {
            savePerfGrade(classId, scoreAid, scoreSid, { score: "" });
            return;
          }
          var num = parseInt(raw, 10);
          if (isNaN(num) || num < 0 || num > maxScore) {
            toast("점수는 0~" + maxScore + " 사이로 입력하세요.");
            scoreInp.value = getPerfGrade(getPerfUpload(classDataFor(classId), scoreAid), scoreSid).score;
            return;
          }
          savePerfGrade(classId, scoreAid, scoreSid, { score: num });
          return;
        }
        var inp = e.target.closest("[data-student-field]");
        if (!inp) return;
        saveStudentField(classId, inp.getAttribute("data-student-id"), inp.getAttribute("data-student-field"), inp.value);
      },
      true
    );

  }

  function classRowLabel(c) {
    return (c.grade || "") + "학년 " + (c.classNum || "") + "반";
  }

  function parseGradeNum(grade) {
    var n = parseInt(String(grade || "").replace(/\D/g, ""), 10);
    return isNaN(n) ? 9999 : n;
  }

  /** 같은 학년일 때 반: 숫자는 1→2→10, 알파벳·기타는 빠른 쪽이 앞 */
  function compareClassNumValues(numA, numB) {
    var sa = String(numA != null ? numA : "").trim();
    var sb = String(numB != null ? numB : "").trim();
    if (!sa && !sb) return 0;
    if (!sa) return 1;
    if (!sb) return -1;
    if (/^\d+$/.test(sa) && /^\d+$/.test(sb)) {
      return parseInt(sa, 10) - parseInt(sb, 10);
    }
    return sa.localeCompare(sb, "ko", { numeric: true, sensitivity: "base" });
  }

  function compareClassRows(a, b) {
    var ga = parseGradeNum(a.grade);
    var gb = parseGradeNum(b.grade);
    if (ga !== gb) return ga - gb;
    return compareClassNumValues(a.classNum, b.classNum);
  }

  /** 과목 열(왼→오): 가장 앞에 올 반 = 학년 최소 → 같은 학년이면 반 번호·알파벳 빠른 순 */
  function subjectColumnSortKey(classes) {
    var best = null;
    classes.forEach(function (c) {
      if (!best || compareClassRows(c, best) < 0) {
        best = c;
      }
    });
    return best;
  }

  function compareSubjectsForColumns(a, b, map) {
    var repA = subjectColumnSortKey(map[a]);
    var repB = subjectColumnSortKey(map[b]);
    if (repA && repB) {
      var byClass = compareClassRows(repA, repB);
      if (byClass !== 0) return byClass;
    }
    return a.localeCompare(b, "ko");
  }

  /** 클래스 관리 열 순서와 동일: 과목 열(학년·반) → 열 안에서 학년·반 오름차순 */
  function classesSortedForDisplay() {
    var grouped = groupClassesBySubject();
    var list = [];
    grouped.subjects.forEach(function (subj) {
      grouped.map[subj].forEach(function (c) {
        list.push(c);
      });
    });
    return list;
  }

  function groupClassesBySubject() {
    var map = {};
    state.classes.forEach(function (c) {
      var subj = (c.subject || "").trim() || "과목 미지정";
      if (!map[subj]) map[subj] = [];
      map[subj].push(c);
    });
    var subjects = Object.keys(map).sort(function (a, b) {
      return compareSubjectsForColumns(a, b, map);
    });
    subjects.forEach(function (s) {
      map[s].sort(compareClassRows);
    });
    return { subjects: subjects, map: map };
  }

  function renderClassList() {
    var host = els.classListHost;
    var empty = els.classEmptyHint;
    if (!host) return;
    host.innerHTML = "";
    if (state.classes.length === 0) {
      if (empty) empty.hidden = false;
      host.style.gridTemplateColumns = "";
      return;
    }
    if (empty) empty.hidden = true;

    var grouped = groupClassesBySubject();
    var n = grouped.subjects.length;
    host.style.gridTemplateColumns = "repeat(" + n + ", minmax(0, 1fr))";

    grouped.subjects.forEach(function (subj) {
      var col = document.createElement("div");
      col.className = "cm-mate-subject-col";
      col.setAttribute("role", "listitem");

      var head = document.createElement("h4");
      head.className = "cm-mate-subject-col__title";
      head.textContent = subj;
      col.appendChild(head);

      var list = document.createElement("div");
      list.className = "cm-mate-subject-col__list";

      var classes = grouped.map[subj];
      if (classes.length === 0) {
        var ph = document.createElement("p");
        ph.className = "cm-mate-subject-col__empty";
        ph.textContent = "등록된 반이 없습니다.";
        list.appendChild(ph);
      } else {
        classes.forEach(function (c) {
          var data = classDataFor(c.id);
          var item = document.createElement("article");
          item.className = "cm-mate-class-item";
          if (ui.selectedClassDetailId === c.id) item.classList.add("is-selected");
          item.setAttribute("data-class-id", c.id);
          item.setAttribute("role", "button");
          item.setAttribute("tabindex", "0");
          item.setAttribute("aria-pressed", ui.selectedClassDetailId === c.id ? "true" : "false");

          var metaBits = ["학생 " + data.students.length + "명"];
          if (c.semester === "1") metaBits.push("1학기");
          if (c.semester === "2") metaBits.push("2학기");

          item.innerHTML =
            '<div class="cm-mate-class-item__head"><strong class="cm-mate-class-item__row">' +
            escapeHtml(classRowLabel(c)) +
            '</strong><span class="cm-mate-class-item__meta">' +
            escapeHtml(metaBits.join(" · ")) +
            "</span></div>";

          var acts = document.createElement("div");
          acts.className = "cm-mate-class-item__actions";
          var bEdit = document.createElement("button");
          bEdit.type = "button";
          bEdit.className = "btn-secondary";
          bEdit.textContent = "수정";
          bEdit.setAttribute("data-class-edit", c.id);
          var bDel = document.createElement("button");
          bDel.type = "button";
          bDel.className = "btn-danger";
          bDel.textContent = "삭제";
          bDel.setAttribute("data-class-del", c.id);
          acts.appendChild(bEdit);
          acts.appendChild(bDel);
          item.appendChild(acts);
          list.appendChild(item);
        });
      }

      col.appendChild(list);
      host.appendChild(col);
    });
  }

  function normalizeHeaderCell(cell) {
    return String(cell || "")
      .trim()
      .replace(/\s+/g, "")
      .replace(/\r?\n/g, "");
  }

  function detectNeisRosterFormat(rows) {
    if (!rows || !rows.length) return "generic";
    var headText = "";
    for (var i = 0; i < Math.min(rows.length, 20); i++) {
      headText += (rows[i] || []).join(" ") + " ";
    }
    if (/교과시간별출석부/.test(headText)) return "neis-attendance";
    if (/과목별출결/.test(headText)) return "neis-subject";
    return "generic";
  }

  function filterStudentsForTargetClass(students, classId, rosterFormat) {
    var c = classById(classId);
    if (!c) return students;
    var wantGrade = String(c.grade || "").trim();
    var wantClass = String(c.classNum || "").trim();
    if (!wantGrade && !wantClass) return students;
    if (rosterFormat === "neis-attendance") {
      if (!wantGrade) return students;
      return students.filter(function (s) {
        return String(s.grade || "").trim() === wantGrade;
      });
    }
    return students.filter(function (s) {
      if (wantGrade && String(s.grade || "").trim() !== wantGrade) return false;
      if (wantClass && String(s.classNum || "").trim() !== wantClass) return false;
      return true;
    });
  }

  function importRosterToClass(classId, file) {
    if (!file || !classId) return;
    var ext = (file.name.split(".").pop() || "").toLowerCase();
    var reader = new FileReader();
    reader.onload = function () {
      var rows = [];
      try {
        if (ext === "csv") {
          rows = parseCsvToRows(String(reader.result || ""));
        } else {
          if (typeof XLSX === "undefined") {
            toast("엑셀 라이브러리를 불러오지 못했습니다.");
            return;
          }
          var wb = XLSX.read(reader.result, { type: "array" });
          var sheet = wb.Sheets[wb.SheetNames[0]];
          rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
        }
      } catch (e) {
        toast("파일을 읽지 못했습니다.");
        return;
      }
      var rosterFormat = detectNeisRosterFormat(rows);
      var parsed = extractStudentsFromRows(rows);
      if (parsed.length === 0) {
        toast("학년·반·번호·성명(또는 번호·이름) 열을 찾지 못했습니다.");
        return;
      }
      var isNeis = parsed.some(function (s) {
        return s.grade || s.classNum;
      });
      var students =
        isNeis || rosterFormat !== "generic"
          ? filterStudentsForTargetClass(parsed, classId, rosterFormat)
          : parsed;
      if (students.length === 0) {
        var c = classById(classId);
        var hint =
          rosterFormat === "neis-attendance"
            ? "클래스 학년이 파일과 일치하는지 확인하세요. (교과시간별출석부는 원적반별로 반 번호가 다릅니다.)"
            : "클래스 학년·반을 확인하세요.";
        toast("선택한 클래스(" + (c ? classDisplayName(c) : "") + ")와 일치하는 학생이 없습니다. " + hint);
        return;
      }
      var data = classDataFor(classId);
      var cRef = classById(classId);
      students.forEach(function (s) {
        data.students.push({
          id: uid(),
          grade: s.grade || (cRef ? cRef.grade : ""),
          classNum: s.classNum || (cRef ? cRef.classNum : ""),
          no: s.no,
          name: s.name,
          career: "",
          notes: "",
        });
      });
      persist();
      var msg = students.length + "명을 등록했습니다.";
      if (parsed.length !== students.length) {
        msg +=
          rosterFormat === "neis-attendance"
            ? " (파일 " + parsed.length + "명 중 학년 일치)"
            : " (파일 " + parsed.length + "명 중 학년·반 일치)";
      }
      toast(msg);
      if (els.officeRosterExcelImport) els.officeRosterExcelImport.value = "";
      if (els.officeRosterFileName) els.officeRosterFileName.textContent = "선택된 파일 없음";
      if (ui.selectedClassDetailId === classId) syncClassStudentDetailPanel();
      renderAll();
    };
    reader.onerror = function () {
      toast("명렬 파일을 읽지 못했습니다.");
      if (els.officeRosterExcelImport) els.officeRosterExcelImport.value = "";
      if (els.officeRosterFileName) els.officeRosterFileName.textContent = "선택된 파일 없음";
    };
    if (ext === "csv") reader.readAsText(file, "utf-8");
    else reader.readAsArrayBuffer(file);
  }

  function parseCsvToRows(text) {
    return text
      .split(/\r?\n/)
      .filter(function (line) {
        return line.trim();
      })
      .map(function (line) {
        return line.split(",").map(function (c) {
          return c.trim().replace(/^"|"$/g, "");
        });
      });
  }

  function extractStudentsFromRows(rows) {
    if (!rows || !rows.length) return [];
    var headerRow = -1;
    var gradeCol = -1;
    var classCol = -1;
    var noCol = -1;
    var nameCol = -1;
    var seqCol = -1;
    for (var r = 0; r < Math.min(rows.length, 40); r++) {
      var row = rows[r];
      if (!row) continue;
      var g = -1;
      var b = -1;
      var n = -1;
      var nm = -1;
      var seq = -1;
      for (var c = 0; c < row.length; c++) {
        var cell = normalizeHeaderCell(row[c]);
        if (!cell) continue;
        if (cell === "연번" || /^연번$/i.test(cell)) seq = c;
        else if (cell === "학년" || /^학년$/i.test(cell)) g = c;
        else if (cell === "반") b = c;
        else if (/^번호$|학번|^no$/i.test(cell)) n = c;
        else if (/^성명$|이름|학생명/.test(cell)) nm = c;
      }
      if (n >= 0 && nm >= 0) {
        headerRow = r;
        gradeCol = g;
        classCol = b;
        noCol = n;
        nameCol = nm;
        seqCol = seq;
        break;
      }
    }
    if (headerRow < 0) {
      noCol = 0;
      nameCol = 1;
      headerRow = 0;
    }
    var out = [];
    var seen = {};
    for (var i = headerRow + 1; i < rows.length; i++) {
      var row2 = rows[i];
      if (!row2) continue;
      var grade = gradeCol >= 0 ? String(row2[gradeCol] != null ? row2[gradeCol] : "").trim() : "";
      var classNum = classCol >= 0 ? String(row2[classCol] != null ? row2[classCol] : "").trim() : "";
      var no = String(row2[noCol] != null ? row2[noCol] : "").trim();
      var name = String(row2[nameCol] != null ? row2[nameCol] : "").trim();
      if (!name) continue;
      if (/합계|계|총|소계|출석|결석/.test(name)) continue;
      if (/^\d+\s*\/\s*\d+$/.test(name)) continue;
      if (/^\d+$/.test(name) && !no) continue;
      if (seqCol >= 0) {
        var seqVal = String(row2[seqCol] != null ? row2[seqCol] : "").trim();
        if (!seqVal && !no && !grade && !classNum) continue;
      }
      var key = grade + "|" + classNum + "|" + no + "|" + name;
      if (seen[key]) continue;
      seen[key] = true;
      out.push({
        grade: grade,
        classNum: classNum,
        no: no || String(out.length + 1),
        name: name,
      });
    }
    return out;
  }

  /* ——— 수행평가 ——— */
  function uniqueSubjectsFromClasses() {
    var map = {};
    state.classes.forEach(function (c) {
      var s = (c.subject || "").trim();
      if (s) map[s] = true;
    });
    return Object.keys(map).sort(function (a, b) {
      return a.localeCompare(b, "ko");
    });
  }

  function classesForSubject(subject) {
    return state.classes.filter(function (c) {
      return (c.subject || "").trim() === subject;
    });
  }

  function ensureSubjectPerf(subject) {
    if (!state.subjectPerf) state.subjectPerf = {};
    if (!state.subjectPerf[subject]) state.subjectPerf[subject] = { assessments: [] };
    if (!Array.isArray(state.subjectPerf[subject].assessments)) state.subjectPerf[subject].assessments = [];
    return state.subjectPerf[subject];
  }

  function subjectAssessments(subject) {
    if (!subject) return [];
    var sp = ensureSubjectPerf(subject);
    return sp.assessments.slice().sort(function (a, b) {
      return String(b.createdAt).localeCompare(String(a.createdAt));
    });
  }

  function purgePerfUploadsForAssessment(assessmentId) {
    state.classes.forEach(function (c) {
      var data = state.classData[c.id];
      if (data && data.perfUploads && data.perfUploads[assessmentId]) {
        delete data.perfUploads[assessmentId];
      }
    });
  }

  function getPerfUpload(data, assessmentId) {
    if (!data || !data.perfUploads) return null;
    var up = data.perfUploads[assessmentId];
    return up ? normalizePerfUpload(up) : null;
  }

  function segmentForStudent(upload, studentId) {
    if (!upload || !Array.isArray(upload.segments)) return { startPage: "", endPage: "" };
    var seg = upload.segments.find(function (s) {
      return s.studentId === studentId;
    });
    if (!seg) return { startPage: "", endPage: "" };
    return {
      startPage: seg.startPage != null ? String(seg.startPage) : "",
      endPage: seg.endPage != null ? String(seg.endPage) : "",
    };
  }

  function initPdfJs() {
    if (typeof pdfjsLib === "undefined") return;
    if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
      pdfjsLib.GlobalWorkerOptions.workerSrc =
        "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    }
  }

  function getPdfPageCountViaPdfLib(bytes) {
    if (typeof PDFLib === "undefined") return Promise.resolve(0);
    var data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return PDFLib.PDFDocument.load(data)
      .then(function (doc) {
        return doc.getPageCount();
      })
      .catch(function () {
        return 0;
      });
  }

  function getPdfPageCountViaPdfJs(bytes) {
    initPdfJs();
    if (typeof pdfjsLib === "undefined") return Promise.resolve(0);
    var data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return pdfjsLib
      .getDocument({ data: data })
      .promise.then(function (pdf) {
        return pdf.numPages;
      })
      .catch(function () {
        return 0;
      });
  }

  function getPdfPageCount(arrayBuffer) {
    var bytes =
      arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    return getPdfPageCountViaPdfLib(bytes).then(function (n) {
      if (n > 0) return n;
      return getPdfPageCountViaPdfJs(bytes);
    });
  }

  function base64ToUint8Array(b64) {
    try {
      var raw = String(b64 || "");
      var comma = raw.indexOf(",");
      if (comma >= 0) raw = raw.slice(comma + 1);
      var binary = atob(raw);
      var len = binary.length;
      var bytes = new Uint8Array(len);
      for (var i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i);
      return bytes;
    } catch (e) {
      return new Uint8Array(0);
    }
  }

  function pdfBytesFromArrayBuffer(buf) {
    if (buf instanceof Uint8Array) return buf;
    return new Uint8Array(buf);
  }

  function getPdfStoredBytes(obj) {
    if (!obj) return Promise.resolve(null);
    if (obj.fileRef) {
      return idbGetPdfBuffer(obj.fileRef).then(function (buf) {
        if (!buf) return null;
        return pdfBytesFromArrayBuffer(buf);
      });
    }
    if (obj.fileData && String(obj.fileData).length) {
      return Promise.resolve(base64ToUint8Array(obj.fileData));
    }
    return Promise.resolve(null);
  }

  function clonePdfBytesForViewer(bytes) {
    if (!bytes) return null;
    if (bytes instanceof Uint8Array) return new Uint8Array(bytes);
    return new Uint8Array(bytes);
  }

  function pdfAllPageIndices(bytes) {
    if (typeof PDFLib === "undefined") return Promise.resolve([]);
    var data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return PDFLib.PDFDocument.load(data)
      .then(function (doc) {
        var n = doc.getPageCount();
        var indices = [];
        for (var i = 0; i < n; i++) indices.push(i);
        return indices;
      })
      .catch(function () {
        return [];
      });
  }

  function computeEqualPageSegments(totalPages, studentCount) {
    if (!studentCount || studentCount < 1 || !totalPages || totalPages < 1) return [];
    var base = Math.floor(totalPages / studentCount);
    var rem = totalPages % studentCount;
    var ranges = [];
    var page = 1;
    for (var i = 0; i < studentCount; i++) {
      var size = base + (i < rem ? 1 : 0);
      if (size < 1) {
        ranges.push({ startPage: "", endPage: "" });
        continue;
      }
      ranges.push({ startPage: page, endPage: page + size - 1 });
      page += size;
    }
    return ranges;
  }

  function getStudentSegmentFromDom(classId, studentId) {
    var host = els.perfPageAssignHost;
    if (!host) return { startPage: NaN, endPage: NaN };
    var row = host.querySelector('[data-perf-seg-student="' + studentId + '"]');
    if (!row) return { startPage: NaN, endPage: NaN };
    var startInp = row.querySelector("[data-perf-start]");
    var endInp = row.querySelector("[data-perf-end]");
    return {
      startPage: parseInt(startInp && startInp.value.trim(), 10),
      endPage: parseInt(endInp && endInp.value.trim(), 10),
    };
  }

  function resolveStudentSegment(classId, studentId, upload, assessmentId) {
    var perfPanel = document.getElementById("panel-performance");
    var useDom =
      classId === ui.perfUploadClassId &&
      assessmentId === ui.perfUploadAssessmentId &&
      perfPanel &&
      !perfPanel.hidden &&
      els.perfPageAssignHost;
    if (useDom) {
      var dom = getStudentSegmentFromDom(classId, studentId);
      if (!isNaN(dom.startPage) && !isNaN(dom.endPage) && dom.startPage >= 1 && dom.endPage >= 1) {
        return dom;
      }
    }
    var saved = segmentForStudent(upload, studentId);
    return {
      startPage: parseInt(saved.startPage, 10),
      endPage: parseInt(saved.endPage, 10),
    };
  }

  function applyEqualPageSplit() {
    var classId = ui.perfUploadClassId;
    var assessmentId = ui.perfUploadAssessmentId;
    if (!classId || !assessmentId) {
      toast("클래스와 수행평가를 선택하세요.");
      return;
    }
    var data = classDataFor(classId);
    var upload = getPerfUpload(data, assessmentId);
    if (!hasPdfStored(upload)) {
      toast("먼저 PDF를 업로드하세요.");
      return;
    }
    var students = studentsSorted(classId);
    if (!students.length) return;
    var total = upload.totalPages || 0;
    if (!total) {
      toast("PDF 쪽수를 확인할 수 없습니다.");
      return;
    }
    var ranges = computeEqualPageSegments(total, students.length);
    var host = els.perfPageAssignHost;
    if (!host) return;
    students.forEach(function (s, i) {
      var row = host.querySelector('[data-perf-seg-student="' + s.id + '"]');
      if (!row) return;
      var startInp = row.querySelector("[data-perf-start]");
      var endInp = row.querySelector("[data-perf-end]");
      var r = ranges[i] || { startPage: "", endPage: "" };
      if (startInp) startInp.value = r.startPage !== "" ? String(r.startPage) : "";
      if (endInp) endInp.value = r.endPage !== "" ? String(r.endPage) : "";
    });
    var base = Math.floor(total / students.length);
    var rem = total % students.length;
    var hint =
      "총 " +
      total +
      "쪽을 " +
      students.length +
      "명에게 균등 분할했습니다.";
    if (rem > 0 && base > 0) {
      hint += " (앞 " + rem + "명 " + (base + 1) + "쪽, 나머지 " + base + "쪽)";
    } else if (students.length > total) {
      hint += " (쪽수보다 학생이 많아 일부는 비워 두었습니다)";
    }
    hint += " 확인 후 저장하세요.";
    toast(hint);
  }

  function openBulkSegmentPdfPreview(studentId, classId, itemId, getUploadFn, resolveSegFn) {
    if (!classId || !itemId || !studentId) return;
    var student = studentById(classId, studentId);
    var data = classDataFor(classId);
    var upload = getUploadFn(data, itemId);
    if (!hasPdfStored(upload)) {
      toast("먼저 PDF를 업로드하세요.");
      return;
    }
    var titleEl = document.getElementById("perfPdfPreviewTitle");
    var rangeEl = document.getElementById("perfPdfPreviewRange");
    var host = document.getElementById("perfPdfPreviewHost");
    if (!host) return;
    if (titleEl) {
      titleEl.textContent = (student ? studentLabel(student, classId) : "학생") + " · PDF 미리보기";
    }
    if (rangeEl) rangeEl.textContent = "";
    host.innerHTML = '<p class="cm-empty-hint">PDF를 불러오는 중…</p>';
    openModal("perfPdfPreviewModal");

    initPdfJs();
    if (typeof pdfjsLib === "undefined") {
      host.innerHTML = '<p class="cm-empty-hint">PDF 뷰어를 불러올 수 없습니다. 새로고침 후 다시 시도하세요.</p>';
      return;
    }
    getPdfStoredBytes(upload)
      .then(function (bytes) {
        var dataBytes = clonePdfBytesForViewer(bytes);
        if (!dataBytes) {
          host.innerHTML = '<p class="cm-empty-hint">PDF 파일을 찾을 수 없습니다. 다시 업로드하세요.</p>';
          return;
        }
        return pdfjsLib.getDocument({ data: dataBytes }).promise.then(function (pdf) {
          var total =
            upload.totalPages && upload.totalPages > 0 ? upload.totalPages : pdf.numPages;
          var seg = resolveSegFn(classId, studentId, upload, itemId);
          var err = validatePerfSegments(total, [
            { studentId: studentId, startPage: seg.startPage, endPage: seg.endPage },
          ]);
          if (err) {
            host.innerHTML =
              '<p class="cm-empty-hint">' +
              escapeHtml(err) +
              " (시작·끝 쪽을 입력하거나 균등 분할 후 저장하세요.)</p>";
            return;
          }
          if (rangeEl) {
            rangeEl.textContent =
              seg.startPage + "쪽 ~ " + seg.endPage + "쪽 (전체 " + total + "쪽 중)";
          }
          host.innerHTML = "";
          var chain = Promise.resolve();
          for (var p = seg.startPage; p <= seg.endPage; p++) {
            (function (pageNum) {
              chain = chain.then(function () {
                return pdf.getPage(pageNum).then(function (page) {
                  var wrap = document.createElement("div");
                  wrap.className = "cm-perf-preview-page";
                  var label = document.createElement("p");
                  label.className = "cm-perf-preview-page-label";
                  label.textContent = pageNum + "쪽";
                  wrap.appendChild(label);
                  var canvas = document.createElement("canvas");
                  var scale = 1.25;
                  var viewport = page.getViewport({ scale: scale });
                  canvas.width = viewport.width;
                  canvas.height = viewport.height;
                  wrap.appendChild(canvas);
                  host.appendChild(wrap);
                  return page.render({ canvasContext: canvas.getContext("2d"), viewport: viewport }).promise;
                });
              });
            })(p);
          }
          return chain;
        });
      })
      .catch(function (err) {
        console.error("pdf preview", err);
        host.innerHTML = '<p class="cm-empty-hint">미리보기를 표시하지 못했습니다. PDF를 다시 업로드해 보세요.</p>';
      });
  }

  function openPerfStudentPreview(studentId, classIdOpt, assessmentIdOpt) {
    openBulkSegmentPdfPreview(
      studentId,
      classIdOpt || ui.perfUploadClassId,
      assessmentIdOpt || ui.perfUploadAssessmentId,
      getPerfUpload,
      resolveStudentSegment
    );
  }

  function setPerfCreateFormEnabled(enabled) {
    var fields = [
      els.perfAssessmentTitle,
      els.perfAssessmentMaxScore,
      els.perfAssessmentDescription,
      els.perfAssessmentSaveBtn,
    ];
    fields.forEach(function (el) {
      if (el) el.disabled = !enabled;
    });
    if (els.perfCreateCard) els.perfCreateCard.classList.toggle("is-disabled", !enabled);
    if (els.perfCreateHint) {
      els.perfCreateHint.textContent = enabled
        ? "해당 과목의 수행평가를 개설합니다."
        : "과목을 선택하면 수행평가를 개설할 수 있습니다.";
    }
  }

  function fillPerfSubjectSelect() {
    if (!els.perfSubjectSelect) return;
    var subjects = uniqueSubjectsFromClasses();
    var prev = ui.perfSubject || els.perfSubjectSelect.value;
    els.perfSubjectSelect.innerHTML = "";
    var ph = document.createElement("option");
    ph.value = "";
    ph.textContent = subjects.length ? "과목을 선택하세요" : "개설된 클래스가 없습니다";
    els.perfSubjectSelect.appendChild(ph);
    subjects.forEach(function (subj) {
      var opt = document.createElement("option");
      opt.value = subj;
      opt.textContent = subj;
      if (subj === prev) opt.selected = true;
      els.perfSubjectSelect.appendChild(opt);
    });
    if (prev && subjects.indexOf(prev) === -1) prev = "";
    ui.perfSubject = prev;
    els.perfSubjectSelect.value = prev;
  }

  function fillPerfUploadClassSelect() {
    if (!els.perfUploadClassSelect) return;
    var subject = ui.perfSubject;
    var classes = subject ? classesForSubject(subject) : [];
    var prev = ui.perfUploadClassId;
    els.perfUploadClassSelect.innerHTML = "";
    if (!subject) {
      var o0 = document.createElement("option");
      o0.value = "";
      o0.textContent = "과목을 먼저 선택하세요";
      els.perfUploadClassSelect.appendChild(o0);
      els.perfUploadClassSelect.disabled = true;
      ui.perfUploadClassId = null;
      return;
    }
    if (!classes.length) {
      var o1 = document.createElement("option");
      o1.value = "";
      o1.textContent = "이 과목의 클래스가 없습니다";
      els.perfUploadClassSelect.appendChild(o1);
      els.perfUploadClassSelect.disabled = true;
      ui.perfUploadClassId = null;
      return;
    }
    classes.forEach(function (c, i) {
      var opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = classDisplayName(c);
      if (c.id === prev) opt.selected = true;
      if (!prev && i === 0) opt.selected = true;
      els.perfUploadClassSelect.appendChild(opt);
    });
    els.perfUploadClassSelect.disabled = false;
    ui.perfUploadClassId = els.perfUploadClassSelect.value || null;
  }

  function fillPerfUploadAssessmentSelect() {
    if (!els.perfUploadAssessmentSelect) return;
    var subject = ui.perfSubject;
    var list = subjectAssessments(subject);
    var prev = ui.perfUploadAssessmentId;
    els.perfUploadAssessmentSelect.innerHTML = "";
    if (!subject) {
      var o0 = document.createElement("option");
      o0.value = "";
      o0.textContent = "과목을 먼저 선택하세요";
      els.perfUploadAssessmentSelect.appendChild(o0);
      els.perfUploadAssessmentSelect.disabled = true;
      ui.perfUploadAssessmentId = null;
      return;
    }
    if (!list.length) {
      var o1 = document.createElement("option");
      o1.value = "";
      o1.textContent = "개설된 수행평가가 없습니다";
      els.perfUploadAssessmentSelect.appendChild(o1);
      els.perfUploadAssessmentSelect.disabled = true;
      ui.perfUploadAssessmentId = null;
      return;
    }
    var prevValid = !!(prev && list.some(function (a) {
      return a.id === prev;
    }));
    list.forEach(function (a, i) {
      var opt = document.createElement("option");
      opt.value = a.id;
      opt.textContent = a.title + " (총점 " + a.maxScore + ")";
      if (prevValid && a.id === prev) opt.selected = true;
      if (!prevValid && i === 0) opt.selected = true;
      els.perfUploadAssessmentSelect.appendChild(opt);
    });
    els.perfUploadAssessmentSelect.disabled = false;
    ui.perfUploadAssessmentId = els.perfUploadAssessmentSelect.value || null;
  }

  function renderPerfAssessmentList() {
    var host = els.perfAssessmentListHost;
    var empty = els.perfAssessmentEmpty;
    if (!host) return;
    host.innerHTML = "";
    var subject = ui.perfSubject;
    if (!subject) {
      if (empty) {
        empty.hidden = false;
        empty.textContent = "과목을 선택하세요.";
      }
      return;
    }
    var list = subjectAssessments(subject);
    if (empty) {
      empty.hidden = list.length > 0;
      empty.textContent = "개설된 수행평가가 없습니다.";
    }
    list.forEach(function (a) {
      var li = document.createElement("li");
      li.className = "cm-mate-perf-assessment-item";
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-secondary cm-mate-list-pick";
      btn.textContent = a.title || "수행평가";
      btn.setAttribute("data-perf-assessment-open", a.id);
      li.appendChild(btn);
      host.appendChild(li);
    });
  }

  function perfAssessmentById(subject, assessmentId) {
    if (!subject || !assessmentId) return null;
    return subjectAssessments(subject).find(function (a) {
      return a.id === assessmentId;
    });
  }

  function openPerfAssessmentDetailModal(assessmentId) {
    var subject = ui.perfSubject;
    var a = perfAssessmentById(subject, assessmentId);
    if (!a) return;
    if (els.perfAssessmentDetailId) els.perfAssessmentDetailId.value = a.id;
    if (els.perfAssessmentDetailModalTitle) els.perfAssessmentDetailModalTitle.textContent = a.title || "수행평가";
    if (els.perfAssessmentDetailMaxScore) els.perfAssessmentDetailMaxScore.value = a.maxScore != null ? String(a.maxScore) : "";
    if (els.perfAssessmentDetailDescription) els.perfAssessmentDetailDescription.value = a.description || "";
    openModal("perfAssessmentDetailModal");
  }

  function savePerfAssessmentDetail() {
    var subject = ui.perfSubject;
    var id = els.perfAssessmentDetailId ? els.perfAssessmentDetailId.value : "";
    var a = perfAssessmentById(subject, id);
    if (!a) return;
    var maxScore = parseInt(els.perfAssessmentDetailMaxScore && els.perfAssessmentDetailMaxScore.value, 10);
    var description = els.perfAssessmentDetailDescription ? els.perfAssessmentDetailDescription.value.trim() : "";
    if (isNaN(maxScore) || maxScore < 1) {
      toast("총점을 입력하세요.");
      return;
    }
    a.maxScore = maxScore;
    a.description = description;
    persist();
    toast("저장했습니다.");
    closeModal("perfAssessmentDetailModal");
    renderPerformance();
  }

  function deletePerfAssessmentDetail() {
    var subject = ui.perfSubject;
    var id = els.perfAssessmentDetailId ? els.perfAssessmentDetailId.value : "";
    if (!subject || !id || !confirm("이 수행평가를 삭제할까요? 업로드된 PDF와 쪽수 배분도 함께 삭제됩니다.")) return;
    var sp = ensureSubjectPerf(subject);
    sp.assessments = sp.assessments.filter(function (a) {
      return a.id !== id;
    });
    purgePerfUploadsForAssessment(id);
    if (ui.perfUploadAssessmentId === id) ui.perfUploadAssessmentId = null;
    persist();
    toast("삭제했습니다.");
    closeModal("perfAssessmentDetailModal");
    renderPerformance();
  }

  function renderPerfPageAssign() {
    var host = els.perfPageAssignHost;
    if (!host) return;
    host.innerHTML = "";
    var classId = ui.perfUploadClassId;
    var assessmentId = ui.perfUploadAssessmentId;
    if (!classId) {
      if (els.perfSegmentSaveActions) els.perfSegmentSaveActions.hidden = true;
      if (els.perfPdfMeta) els.perfPdfMeta.hidden = true;
      if (els.perfBulkPdfInput) els.perfBulkPdfInput.disabled = true;
      host.innerHTML = '<p class="cm-empty-hint">클래스를 선택하세요.</p>';
      return;
    }
    if (!assessmentId) {
      if (els.perfSegmentSaveActions) els.perfSegmentSaveActions.hidden = true;
      if (els.perfPdfMeta) els.perfPdfMeta.hidden = true;
      if (els.perfBulkPdfInput) els.perfBulkPdfInput.disabled = true;
      host.innerHTML = '<p class="cm-empty-hint">수행평가를 선택하세요.</p>';
      return;
    }
    var students = studentsSorted(classId);
    var data = classDataFor(classId);
    var upload = getPerfUpload(data, assessmentId);
    var hasPdf = hasPdfStored(upload);
    if (els.perfBulkPdfInput) els.perfBulkPdfInput.disabled = !students.length;
    if (els.perfSegmentSaveActions) els.perfSegmentSaveActions.hidden = !hasPdf || !students.length;
    if (els.perfPdfMeta) {
      if (hasPdf) {
        els.perfPdfMeta.hidden = false;
        els.perfPdfMeta.textContent =
          "업로드: " +
          upload.fileName +
          " · 총 " +
          (upload.totalPages || "?") +
          "쪽 · 마지막 저장 " +
          (upload.updatedAt ? formatDateKo(new Date(upload.updatedAt)) : "—");
      } else {
        els.perfPdfMeta.hidden = true;
      }
    }
    if (!students.length) {
      host.innerHTML = '<p class="cm-empty-hint">학생 명단을 먼저 등록하세요. (관리실에서 명단 업로드)</p>';
      return;
    }
    var total = hasPdf ? upload.totalPages || 0 : 0;
    var html = '<div class="cm-mate-perf-seg-toolbar">';
    if (hasPdf) {
      html +=
        '<p class="cm-settings-note">전체 ' +
        total +
        "쪽 · 각 학생의 시작·끝 쪽을 입력하거나 균등 분할을 사용하세요.</p>" +
        '<button type="button" class="btn-secondary" data-perf-equal-split>쪽수 균등 분할</button>';
    } else {
      html +=
        '<p class="cm-settings-note">아래 학생 목록을 확인한 뒤, 스캔 PDF를 업로드하면 쪽수를 배분할 수 있습니다.</p>';
    }
    html += "</div>";
    html += '<div class="cm-mate-perf-page-table-wrap"><table class="cm-mate-perf-page-table"><thead><tr>';
    html += studentTableHeadHtml("<th>시작 쪽</th><th>끝 쪽</th><th>미리보기</th>") + "</tr></thead><tbody>";
    students.forEach(function (s) {
      var seg = upload ? segmentForStudent(upload, s.id) : { startPage: "", endPage: "" };
      var hasRange = hasPdf && seg.startPage && seg.endPage;
      var inpDisabled = hasPdf ? "" : " disabled";
      var maxAttr = hasPdf && total ? ' max="' + total + '"' : "";
      html +=
        '<tr data-perf-seg-student="' +
        escapeAttr(s.id) +
        '">' +
        studentTableCellsHtml(s, classId) +
        '<td><input type="number" class="school-filter-select cm-input-text cm-perf-page-inp" data-perf-start min="1"' +
        maxAttr +
        ' value="' +
        escapeAttr(seg.startPage) +
        '" placeholder="시작"' +
        inpDisabled +
        " /></td><td><input type=\"number\" class=\"school-filter-select cm-input-text cm-perf-page-inp\" data-perf-end min=\"1\"" +
        maxAttr +
        ' value="' +
        escapeAttr(seg.endPage) +
        '" placeholder="끝"' +
        inpDisabled +
        ' /></td><td><button type="button" class="btn-secondary cm-perf-preview-btn" data-perf-preview="' +
        escapeAttr(s.id) +
        '"' +
        (hasRange ? "" : " disabled") +
        ">미리보기</button></td></tr>";
    });
    html += "</tbody></table></div>";
    host.innerHTML = html;
  }

  function readPerfSegmentsFromDom(classId) {
    var host = els.perfPageAssignHost;
    var students = studentsSorted(classId);
    var segments = [];
    if (!host) return segments;
    students.forEach(function (s) {
      var row = host.querySelector('[data-perf-seg-student="' + s.id + '"]');
      if (!row) return;
      var startInp = row.querySelector("[data-perf-start]");
      var endInp = row.querySelector("[data-perf-end]");
      var startRaw = startInp ? startInp.value.trim() : "";
      var endRaw = endInp ? endInp.value.trim() : "";
      if (!startRaw && !endRaw) return;
      segments.push({
        studentId: s.id,
        startPage: parseInt(startRaw, 10),
        endPage: parseInt(endRaw, 10),
      });
    });
    return segments;
  }

  function validatePerfSegments(totalPages, segments) {
    if (!totalPages || totalPages < 1) return "PDF 쪽수를 확인할 수 없습니다. PDF를 다시 업로드하세요.";
    for (var i = 0; i < segments.length; i++) {
      var seg = segments[i];
      if (isNaN(seg.startPage) || isNaN(seg.endPage)) return "쪽수는 숫자로 입력하세요.";
      if (seg.startPage < 1 || seg.endPage < 1 || seg.startPage > totalPages || seg.endPage > totalPages) {
        return "쪽수는 1~" + totalPages + " 범위여야 합니다.";
      }
      if (seg.startPage > seg.endPage) return "시작 쪽이 끝 쪽보다 클 수 없습니다.";
    }
    return null;
  }

  function savePerfSegments() {
    var classId = ui.perfUploadClassId;
    var assessmentId = ui.perfUploadAssessmentId;
    if (!classId || !assessmentId) {
      toast("클래스와 수행평가를 선택하세요.");
      return;
    }
    var data = classDataFor(classId);
    var upload = getPerfUpload(data, assessmentId);
    if (!hasPdfStored(upload)) {
      toast("먼저 PDF를 업로드하세요.");
      return;
    }
    var segments = readPerfSegmentsFromDom(classId);
    var err = validatePerfSegments(upload.totalPages, segments);
    if (err) {
      toast(err);
      return;
    }
    upload.segments = segments;
    upload.updatedAt = new Date().toISOString();
    data.perfUploads[assessmentId] = upload;
    if (!persist()) {
      toast("저장에 실패했습니다. PDF 용량이 너무 크거나 브라우저 저장 한도를 초과했을 수 있습니다.");
      return;
    }
    toast("쪽수 배분을 저장했습니다.");
    renderPerfPageAssign();
  }

  function clearPerfPdf() {
    var classId = ui.perfUploadClassId;
    var assessmentId = ui.perfUploadAssessmentId;
    if (!classId || !assessmentId) return;
    if (!confirm("업로드한 PDF와 쪽수 배분을 삭제할까요?")) return;
    var data = classDataFor(classId);
    var up = data.perfUploads && data.perfUploads[assessmentId];
    var ref = up && up.fileRef;
    function finishClearPerfPdf() {
      if (data.perfUploads && data.perfUploads[assessmentId]) {
        delete data.perfUploads[assessmentId];
        persist();
      }
      if (els.perfBulkPdfInput) els.perfBulkPdfInput.value = "";
      toast("삭제했습니다.");
      renderPerfPageAssign();
    }
    if (ref) {
      idbDeletePdfKey(ref).then(finishClearPerfPdf).catch(finishClearPerfPdf);
    } else {
      finishClearPerfPdf();
    }
  }

  function handlePerfBulkPdfUpload(file) {
    var classId = ui.perfUploadClassId;
    var assessmentId = ui.perfUploadAssessmentId;
    if (!classId || !assessmentId) {
      toast("클래스와 수행평가를 선택하세요.");
      return;
    }
    if (!file) return;
    if (!isPdfUploadFile(file)) {
      toast("PDF 파일만 업로드할 수 있습니다.");
      return;
    }
    if (file.size > PDF_MAX_BYTES) {
      toast("PDF는 " + pdfMaxSizeLabel() + " 이하만 업로드할 수 있습니다.");
      return;
    }
    if (!window.indexedDB) {
      toast("이 브라우저는 PDF 저장(IndexedDB)을 지원하지 않습니다.");
      return;
    }
    toast("PDF 업로드 중…");
    var readerBuf = new FileReader();
    readerBuf.onload = function () {
      var buf = readerBuf.result;
      getPdfPageCount(buf).then(function (numPages) {
        var data = classDataFor(classId);
        if (!data.perfUploads) data.perfUploads = {};
        var prev = getPerfUpload(data, assessmentId);
        var refKey = pdfRefPerf(classId, assessmentId);
        if (prev && prev.fileRef && prev.fileRef !== refKey) {
          idbDeletePdfKey(prev.fileRef);
        }
        idbPutPdfBuffer(refKey, buf)
          .then(function () {
            data.perfUploads[assessmentId] = {
              fileName: file.name,
              fileMime: file.type || "application/pdf",
              fileRef: refKey,
              totalPages: numPages,
              segments: prev && Array.isArray(prev.segments) ? prev.segments : [],
              grades: prev && prev.grades ? prev.grades : {},
              updatedAt: new Date().toISOString(),
            };
            if (!persistMetadataAfterPdfSave()) {
              idbDeletePdfKey(refKey);
              delete data.perfUploads[assessmentId];
              toast(storageQuotaErrorHint({ name: "QuotaExceededError" }));
              return;
            }
            if (numPages > 0) {
              toast("PDF를 업로드했습니다. (총 " + numPages + "쪽)");
            } else {
              toast("PDF를 저장했습니다. 쪽수를 자동으로 읽지 못해 직접 입력해 주세요.");
            }
            renderPerfPageAssign();
          })
          .catch(function (err) {
            console.error("perf pdf upload", err);
            toast(storageQuotaErrorHint(err));
          });
      });
    };
    readerBuf.onerror = function () {
      toast("파일을 읽지 못했습니다.");
    };
    readerBuf.readAsArrayBuffer(file);
  }

  function renderPerformance() {
    fillPerfSubjectSelect();
    var subject = ui.perfSubject;
    setPerfCreateFormEnabled(!!subject);
    renderPerfAssessmentList();
    fillPerfUploadClassSelect();
    fillPerfUploadAssessmentSelect();
    renderPerfPageAssign();
  }

  /* ——— 수업활동 ——— */
  function ensureSubjectActivity(subject) {
    if (!state.subjectActivity) state.subjectActivity = {};
    if (!state.subjectActivity[subject]) state.subjectActivity[subject] = { activities: [] };
    if (!Array.isArray(state.subjectActivity[subject].activities)) state.subjectActivity[subject].activities = [];
    return state.subjectActivity[subject];
  }

  function subjectActivities(subject) {
    if (!subject) return [];
    var sa = ensureSubjectActivity(subject);
    return sa.activities.slice().sort(function (a, b) {
      return String(b.createdAt).localeCompare(String(a.createdAt));
    });
  }

  function purgeActivityRecordsForActivity(activityId) {
    state.classes.forEach(function (c) {
      var data = state.classData[c.id];
      if (!data) return;
      if (data.activityRecords && data.activityRecords[activityId]) {
        delete data.activityRecords[activityId];
      }
      if (data.activityBulkUploads && data.activityBulkUploads[activityId]) {
        delete data.activityBulkUploads[activityId];
      }
    });
  }

  function normalizeActivityBulkUpload(upload) {
    if (!upload) return upload;
    if (!Array.isArray(upload.segments)) upload.segments = [];
    return upload;
  }

  function getActivityBulkUpload(data, activityId) {
    if (!data || !data.activityBulkUploads) return null;
    var up = data.activityBulkUploads[activityId];
    return up ? normalizeActivityBulkUpload(up) : null;
  }

  function getActivityBulkSegmentFromDom(classId, studentId) {
    var host = els.activityPageAssignHost;
    if (!host) return { startPage: NaN, endPage: NaN };
    var row = host.querySelector('[data-activity-seg-student="' + studentId + '"]');
    if (!row) return { startPage: NaN, endPage: NaN };
    var startInp = row.querySelector("[data-activity-start]");
    var endInp = row.querySelector("[data-activity-end]");
    return {
      startPage: parseInt(startInp && startInp.value.trim(), 10),
      endPage: parseInt(endInp && endInp.value.trim(), 10),
    };
  }

  function resolveActivityBulkSegment(classId, studentId, upload, activityId) {
    var panel = document.getElementById("panel-activity");
    var useDom =
      classId === ui.activityRecordClassId &&
      activityId === ui.activityRecordActivityId &&
      panel &&
      !panel.hidden &&
      els.activityPageAssignHost;
    if (useDom) {
      var dom = getActivityBulkSegmentFromDom(classId, studentId);
      if (!isNaN(dom.startPage) && !isNaN(dom.endPage) && dom.startPage >= 1 && dom.endPage >= 1) {
        return dom;
      }
    }
    var saved = segmentForStudent(upload, studentId);
    return {
      startPage: parseInt(saved.startPage, 10),
      endPage: parseInt(saved.endPage, 10),
    };
  }

  function readActivityBulkSegmentsFromDom(classId) {
    var host = els.activityPageAssignHost;
    var students = studentsSorted(classId);
    var segments = [];
    if (!host) return segments;
    students.forEach(function (s) {
      var row = host.querySelector('[data-activity-seg-student="' + s.id + '"]');
      if (!row) return;
      var startInp = row.querySelector("[data-activity-start]");
      var endInp = row.querySelector("[data-activity-end]");
      var startRaw = startInp ? startInp.value.trim() : "";
      var endRaw = endInp ? endInp.value.trim() : "";
      if (!startRaw && !endRaw) return;
      segments.push({
        studentId: s.id,
        startPage: parseInt(startRaw, 10),
        endPage: parseInt(endRaw, 10),
      });
    });
    return segments;
  }

  function applyEqualActivityPageSplit() {
    var classId = ui.activityRecordClassId;
    var activityId = ui.activityRecordActivityId;
    if (!classId || !activityId) {
      toast("클래스와 수업활동을 선택하세요.");
      return;
    }
    var data = classDataFor(classId);
    var upload = getActivityBulkUpload(data, activityId);
    if (!hasPdfStored(upload)) {
      toast("먼저 PDF를 업로드하세요.");
      return;
    }
    var students = studentsSorted(classId);
    if (!students.length) return;
    var total = upload.totalPages || 0;
    if (!total) {
      toast("PDF 쪽수를 확인할 수 없습니다.");
      return;
    }
    var ranges = computeEqualPageSegments(total, students.length);
    var host = els.activityPageAssignHost;
    if (!host) return;
    students.forEach(function (s, i) {
      var row = host.querySelector('[data-activity-seg-student="' + s.id + '"]');
      if (!row) return;
      var startInp = row.querySelector("[data-activity-start]");
      var endInp = row.querySelector("[data-activity-end]");
      var r = ranges[i] || { startPage: "", endPage: "" };
      if (startInp) startInp.value = r.startPage !== "" ? String(r.startPage) : "";
      if (endInp) endInp.value = r.endPage !== "" ? String(r.endPage) : "";
    });
    var base = Math.floor(total / students.length);
    var rem = total % students.length;
    var hint = "총 " + total + "쪽을 " + students.length + "명에게 균등 분할했습니다.";
    if (rem > 0 && base > 0) {
      hint += " (앞 " + rem + "명 " + (base + 1) + "쪽, 나머지 " + base + "쪽)";
    } else if (students.length > total) {
      hint += " (쪽수보다 학생이 많아 일부는 비워 두었습니다)";
    }
    hint += " 확인 후 저장하세요.";
    toast(hint);
  }

  function saveActivityBulkSegments() {
    var classId = ui.activityRecordClassId;
    var activityId = ui.activityRecordActivityId;
    if (!classId || !activityId) {
      toast("클래스와 수업활동을 선택하세요.");
      return;
    }
    var data = classDataFor(classId);
    var upload = getActivityBulkUpload(data, activityId);
    if (!hasPdfStored(upload)) {
      toast("먼저 PDF를 업로드하세요.");
      return;
    }
    var segments = readActivityBulkSegmentsFromDom(classId);
    var err = validatePerfSegments(upload.totalPages, segments);
    if (err) {
      toast(err);
      return;
    }
    upload.segments = segments;
    upload.updatedAt = new Date().toISOString();
    data.activityBulkUploads[activityId] = upload;
    if (!persist()) {
      toast("저장에 실패했습니다. PDF 용량이 너무 크거나 브라우저 저장 한도를 초과했을 수 있습니다.");
      return;
    }
    toast("쪽수 배분을 저장했습니다.");
    renderActivityBulkPageAssign();
    renderActivityStudentRecords();
  }

  function clearActivityBulkPdf() {
    var classId = ui.activityRecordClassId;
    var activityId = ui.activityRecordActivityId;
    if (!classId || !activityId) return;
    if (!confirm("업로드한 스캔 PDF와 쪽수 배분을 삭제할까요?")) return;
    var data = classDataFor(classId);
    var up = data.activityBulkUploads && data.activityBulkUploads[activityId];
    var ref = up && up.fileRef;
    function finishClearActivityBulkPdf() {
      if (data.activityBulkUploads && data.activityBulkUploads[activityId]) {
        delete data.activityBulkUploads[activityId];
        persist();
      }
      if (els.activityBulkPdfInput) els.activityBulkPdfInput.value = "";
      toast("삭제했습니다.");
      renderActivityBulkPageAssign();
      renderActivityStudentRecords();
    }
    if (ref) {
      idbDeletePdfKey(ref).then(finishClearActivityBulkPdf).catch(finishClearActivityBulkPdf);
    } else {
      finishClearActivityBulkPdf();
    }
  }

  function handleActivityBulkPdfUpload(file) {
    var classId = ui.activityRecordClassId;
    var activityId = ui.activityRecordActivityId;
    if (!classId || !activityId) {
      toast("클래스와 수업활동을 선택하세요.");
      return;
    }
    if (!file) return;
    if (!isPdfUploadFile(file)) {
      toast("PDF 파일만 업로드할 수 있습니다.");
      return;
    }
    if (file.size > PDF_MAX_BYTES) {
      toast("PDF는 " + pdfMaxSizeLabel() + " 이하만 업로드할 수 있습니다.");
      return;
    }
    if (!window.indexedDB) {
      toast("이 브라우저는 PDF 저장(IndexedDB)을 지원하지 않습니다.");
      return;
    }
    toast("PDF 업로드 중…");
    var readerBuf = new FileReader();
    readerBuf.onload = function () {
      var buf = readerBuf.result;
      getPdfPageCount(buf).then(function (numPages) {
        var data = classDataFor(classId);
        if (!data.activityBulkUploads) data.activityBulkUploads = {};
        var prev = getActivityBulkUpload(data, activityId);
        var refKey = pdfRefActBulk(classId, activityId);
        if (prev && prev.fileRef && prev.fileRef !== refKey) {
          idbDeletePdfKey(prev.fileRef);
        }
        idbPutPdfBuffer(refKey, buf)
          .then(function () {
            data.activityBulkUploads[activityId] = {
              fileName: file.name,
              fileMime: file.type || "application/pdf",
              fileRef: refKey,
              totalPages: numPages,
              segments: prev && Array.isArray(prev.segments) ? prev.segments : [],
              updatedAt: new Date().toISOString(),
            };
            if (!persistMetadataAfterPdfSave()) {
              idbDeletePdfKey(refKey);
              delete data.activityBulkUploads[activityId];
              toast(storageQuotaErrorHint({ name: "QuotaExceededError" }));
              return;
            }
            if (numPages > 0) {
              toast("PDF를 업로드했습니다. (총 " + numPages + "쪽)");
            } else {
              toast("PDF를 저장했습니다. 쪽수를 자동으로 읽지 못해 직접 입력해 주세요.");
            }
            renderActivityBulkPageAssign();
            renderActivityStudentRecords();
          })
          .catch(function (err) {
            console.error("activity pdf upload", err);
            toast(storageQuotaErrorHint(err));
          });
      });
    };
    readerBuf.onerror = function () {
      toast("파일을 읽지 못했습니다.");
    };
    readerBuf.readAsArrayBuffer(file);
  }

  function openActivityBulkStudentPreview(studentId) {
    openBulkSegmentPdfPreview(
      studentId,
      ui.activityRecordClassId,
      ui.activityRecordActivityId,
      getActivityBulkUpload,
      resolveActivityBulkSegment
    );
  }

  function renderActivityBulkPageAssign() {
    var host = els.activityPageAssignHost;
    if (!host) return;
    host.innerHTML = "";
    var classId = ui.activityRecordClassId;
    var activityId = ui.activityRecordActivityId;
    if (!classId || !activityId) {
      if (els.activitySegmentSaveActions) els.activitySegmentSaveActions.hidden = true;
      if (els.activityBulkPdfMeta) els.activityBulkPdfMeta.hidden = true;
      if (els.activityBulkPdfInput) els.activityBulkPdfInput.disabled = true;
      return;
    }
    var students = studentsSorted(classId);
    var data = classDataFor(classId);
    var upload = getActivityBulkUpload(data, activityId);
    var hasPdf = hasPdfStored(upload);
    if (els.activityBulkPdfInput) els.activityBulkPdfInput.disabled = !students.length;
    if (els.activitySegmentSaveActions) els.activitySegmentSaveActions.hidden = !hasPdf;
    if (els.activityBulkPdfMeta) {
      if (hasPdf) {
        els.activityBulkPdfMeta.hidden = false;
        els.activityBulkPdfMeta.textContent =
          "업로드: " +
          upload.fileName +
          " · 총 " +
          (upload.totalPages || "?") +
          "쪽 · 마지막 저장 " +
          (upload.updatedAt ? formatDateKo(new Date(upload.updatedAt)) : "—");
      } else {
        els.activityBulkPdfMeta.hidden = true;
      }
    }
    if (!students.length) {
      host.innerHTML = '<p class="cm-empty-hint">학생 명단을 먼저 등록하세요.</p>';
      return;
    }
    if (!hasPdf) {
      host.innerHTML = '<p class="cm-empty-hint">스캔 PDF를 업로드한 뒤 학생별 쪽수를 입력하세요.</p>';
      return;
    }
    var total = upload.totalPages || 0;
    var html =
      '<div class="cm-mate-perf-seg-toolbar">' +
      '<p class="cm-settings-note">전체 ' +
      total +
      "쪽 · 각 학생의 시작·끝 쪽을 입력하거나 균등 분할을 사용하세요.</p>" +
      '<button type="button" class="btn-secondary" data-activity-equal-split>쪽수 균등 분할</button>' +
      "</div>";
    html += '<div class="cm-mate-perf-page-table-wrap"><table class="cm-mate-perf-page-table"><thead><tr>';
    html += studentTableHeadHtml("<th>시작 쪽</th><th>끝 쪽</th><th>미리보기</th>") + "</tr></thead><tbody>";
    students.forEach(function (s) {
      var seg = segmentForStudent(upload, s.id);
      var hasRange = seg.startPage && seg.endPage;
      html +=
        '<tr data-activity-seg-student="' +
        escapeAttr(s.id) +
        '">' +
        studentTableCellsHtml(s, classId) +
        '<td><input type="number" class="school-filter-select cm-input-text cm-perf-page-inp" data-activity-start min="1" max="' +
        total +
        '" value="' +
        escapeAttr(seg.startPage) +
        '" placeholder="시작" /></td><td><input type="number" class="school-filter-select cm-input-text cm-perf-page-inp" data-activity-end min="1" max="' +
        total +
        '" value="' +
        escapeAttr(seg.endPage) +
        '" placeholder="끝" /></td><td><button type="button" class="btn-secondary cm-perf-preview-btn" data-activity-bulk-preview="' +
        escapeAttr(s.id) +
        '"' +
        (hasRange ? "" : " disabled") +
        ">미리보기</button></td></tr>";
    });
    html += "</tbody></table></div>";
    host.innerHTML = html;
  }

  function getActivityRecord(data, activityId, studentId) {
    if (!data || !data.activityRecords || !data.activityRecords[activityId]) return null;
    return data.activityRecords[activityId][studentId] || null;
  }

  function ensureActivityRecord(data, activityId, studentId) {
    if (!data.activityRecords) data.activityRecords = {};
    if (!data.activityRecords[activityId]) data.activityRecords[activityId] = {};
    if (!data.activityRecords[activityId][studentId]) {
      data.activityRecords[activityId][studentId] = {
        fileName: "",
        fileMime: "",
        fileRef: "",
        notes: "",
        updatedAt: "",
      };
    }
    return data.activityRecords[activityId][studentId];
  }

  function saveActivityRecord(classId, activityId, studentId, patch) {
    var data = classDataFor(classId);
    if (!data || !activityId || !studentId) return;
    var rec = ensureActivityRecord(data, activityId, studentId);
    if (patch.fileName !== undefined) rec.fileName = patch.fileName;
    if (patch.fileMime !== undefined) rec.fileMime = patch.fileMime;
    if (patch.fileRef !== undefined) {
      if (patch.fileRef) rec.fileRef = patch.fileRef;
      else delete rec.fileRef;
    }
    if (patch.fileData !== undefined) {
      if (patch.fileData) rec.fileData = patch.fileData;
      else delete rec.fileData;
    }
    if (patch.notes !== undefined) rec.notes = patch.notes;
    rec.updatedAt = new Date().toISOString();
    return persistMetadataAfterPdfSave();
  }

  function setActivityCreateFormEnabled(enabled) {
    var fields = [els.activityTitle, els.activityDescription, els.activitySaveBtn];
    fields.forEach(function (el) {
      if (el) el.disabled = !enabled;
    });
    if (els.activityCreateCard) els.activityCreateCard.classList.toggle("is-disabled", !enabled);
    if (els.activityCreateHint) {
      els.activityCreateHint.textContent = enabled
        ? "해당 과목의 수업활동을 개설합니다."
        : "과목을 선택하면 수업활동을 개설할 수 있습니다.";
    }
  }

  function fillActivitySubjectSelect() {
    if (!els.activitySubjectSelect) return;
    var subjects = uniqueSubjectsFromClasses();
    var prev = ui.activitySubject || els.activitySubjectSelect.value;
    els.activitySubjectSelect.innerHTML = "";
    var ph = document.createElement("option");
    ph.value = "";
    ph.textContent = subjects.length ? "과목을 선택하세요" : "개설된 클래스가 없습니다";
    els.activitySubjectSelect.appendChild(ph);
    subjects.forEach(function (subj) {
      var opt = document.createElement("option");
      opt.value = subj;
      opt.textContent = subj;
      if (subj === prev) opt.selected = true;
      els.activitySubjectSelect.appendChild(opt);
    });
    if (prev && subjects.indexOf(prev) === -1) prev = "";
    ui.activitySubject = prev;
    els.activitySubjectSelect.value = prev;
  }

  function fillActivityRecordClassSelect() {
    if (!els.activityRecordClassSelect) return;
    var subject = ui.activitySubject;
    var classes = subject ? classesForSubject(subject) : [];
    var prev = ui.activityRecordClassId;
    els.activityRecordClassSelect.innerHTML = "";
    if (!subject) {
      var o0 = document.createElement("option");
      o0.value = "";
      o0.textContent = "과목을 먼저 선택하세요";
      els.activityRecordClassSelect.appendChild(o0);
      els.activityRecordClassSelect.disabled = true;
      ui.activityRecordClassId = null;
      return;
    }
    if (!classes.length) {
      var o1 = document.createElement("option");
      o1.value = "";
      o1.textContent = "이 과목의 클래스가 없습니다";
      els.activityRecordClassSelect.appendChild(o1);
      els.activityRecordClassSelect.disabled = true;
      ui.activityRecordClassId = null;
      return;
    }
    classes.forEach(function (c, i) {
      var opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = classDisplayName(c);
      if (c.id === prev) opt.selected = true;
      if (!prev && i === 0) opt.selected = true;
      els.activityRecordClassSelect.appendChild(opt);
    });
    els.activityRecordClassSelect.disabled = false;
    ui.activityRecordClassId = els.activityRecordClassSelect.value || null;
  }

  function fillActivityRecordActivitySelect() {
    if (!els.activityRecordActivitySelect) return;
    var subject = ui.activitySubject;
    var list = subjectActivities(subject);
    var prev = ui.activityRecordActivityId;
    els.activityRecordActivitySelect.innerHTML = "";
    if (!subject) {
      var o0 = document.createElement("option");
      o0.value = "";
      o0.textContent = "과목을 먼저 선택하세요";
      els.activityRecordActivitySelect.appendChild(o0);
      els.activityRecordActivitySelect.disabled = true;
      ui.activityRecordActivityId = null;
      return;
    }
    if (!list.length) {
      var o1 = document.createElement("option");
      o1.value = "";
      o1.textContent = "개설된 수업활동이 없습니다";
      els.activityRecordActivitySelect.appendChild(o1);
      els.activityRecordActivitySelect.disabled = true;
      ui.activityRecordActivityId = null;
      return;
    }
    var ph = document.createElement("option");
    ph.value = "";
    ph.textContent = "수업활동을 선택하세요";
    els.activityRecordActivitySelect.appendChild(ph);
    list.forEach(function (a) {
      var opt = document.createElement("option");
      opt.value = a.id;
      opt.textContent = a.title;
      if (a.id === prev) opt.selected = true;
      els.activityRecordActivitySelect.appendChild(opt);
    });
    els.activityRecordActivitySelect.disabled = false;
    ui.activityRecordActivityId = els.activityRecordActivitySelect.value || null;
  }

  function renderActivityList() {
    var host = els.activityListHost;
    var empty = els.activityEmpty;
    if (!host) return;
    host.innerHTML = "";
    var subject = ui.activitySubject;
    if (!subject) {
      if (empty) {
        empty.hidden = false;
        empty.textContent = "과목을 선택하세요.";
      }
      return;
    }
    var list = subjectActivities(subject);
    if (empty) {
      empty.hidden = list.length > 0;
      empty.textContent = "개설된 수업활동이 없습니다.";
    }
    list.forEach(function (a) {
      var li = document.createElement("li");
      li.className = "cm-mate-activity-item";
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-secondary cm-mate-list-pick";
      btn.textContent = a.title || "수업활동";
      btn.setAttribute("data-activity-open", a.id);
      li.appendChild(btn);
      host.appendChild(li);
    });
  }

  function activityById(subject, activityId) {
    if (!subject || !activityId) return null;
    return subjectActivities(subject).find(function (a) {
      return a.id === activityId;
    });
  }

  function openActivityDetailModal(activityId) {
    var subject = ui.activitySubject;
    var a = activityById(subject, activityId);
    if (!a) return;
    if (els.activityDetailId) els.activityDetailId.value = a.id;
    if (els.activityDetailModalTitle) els.activityDetailModalTitle.textContent = a.title || "수업활동";
    if (els.activityDetailDescription) els.activityDetailDescription.value = a.description || "";
    openModal("activityDetailModal");
  }

  function saveActivityDetail() {
    var subject = ui.activitySubject;
    var id = els.activityDetailId ? els.activityDetailId.value : "";
    var a = activityById(subject, id);
    if (!a) return;
    var description = els.activityDetailDescription ? els.activityDetailDescription.value.trim() : "";
    a.description = description;
    persist();
    toast("저장했습니다.");
    closeModal("activityDetailModal");
    renderActivity();
  }

  function deleteActivityDetail() {
    var subject = ui.activitySubject;
    var id = els.activityDetailId ? els.activityDetailId.value : "";
    if (!subject || !id || !confirm("이 수업활동을 삭제할까요? 학생별 PDF·특기사항도 함께 삭제됩니다.")) return;
    var sa = ensureSubjectActivity(subject);
    sa.activities = sa.activities.filter(function (a) {
      return a.id !== id;
    });
    purgeActivityRecordsForActivity(id);
    if (ui.activityRecordActivityId === id) ui.activityRecordActivityId = null;
    persist();
    toast("삭제했습니다.");
    closeModal("activityDetailModal");
    renderActivity();
  }

  function renderActivityStudentRecords() {
    var host = els.activityStudentRecordsHost;
    if (!host) return;
    host.innerHTML = "";
    var classId = ui.activityRecordClassId;
    var activityId = ui.activityRecordActivityId;
    if (!classId || !activityId) {
      host.innerHTML = '<p class="cm-empty-hint">클래스와 수업활동을 선택하세요.</p>';
      return;
    }
    var students = studentsSorted(classId);
    var data = classDataFor(classId);
    var activity = subjectActivities(ui.activitySubject).find(function (a) {
      return a.id === activityId;
    });
    if (!students.length) {
      host.innerHTML = '<p class="cm-empty-hint">학생 명단을 먼저 등록하세요.</p>';
      return;
    }
    var html = "";
    if (activity && activity.description) {
      html += '<p class="cm-mate-activity-record-desc">' + escapeHtml(activity.description) + "</p>";
    }
    var bulk = getActivityBulkUpload(data, activityId);
    html += '<div class="cm-mate-perf-page-table-wrap"><table class="cm-activity-records-table"><thead><tr>';
    html += studentTableHeadHtml("<th>개별 PDF</th><th>활동 특기사항</th>") + "</tr></thead><tbody>";
    students.forEach(function (s) {
      var rec = getActivityRecord(data, activityId, s.id) || {};
      var hasIndPdf = !!(rec.fileName && hasPdfStored(rec));
      var bulkSeg = bulk ? segmentForStudent(bulk, s.id) : { startPage: "", endPage: "" };
      var hasBulkRange = bulkSeg.startPage && bulkSeg.endPage;
      html +=
        '<tr data-activity-record-row="' +
        escapeAttr(s.id) +
        '">' +
        studentTableCellsHtml(s, classId) +
        '<td class="cm-activity-pdf-cell">';
      if (hasBulkRange) {
        html +=
          '<p class="cm-activity-bulk-range">스캔 PDF ' +
          escapeHtml(bulkSeg.startPage) +
          "~" +
          escapeHtml(bulkSeg.endPage) +
          '쪽 <button type="button" class="btn-secondary cm-perf-preview-btn" data-activity-bulk-preview="' +
          escapeAttr(s.id) +
          '">보기</button></p>';
      }
      html +=
        '<label class="btn-secondary cm-file-label cm-mate-file-btn cm-activity-pdf-label">개별 PDF<input type="file" accept="application/pdf,.pdf" hidden data-activity-pdf data-student-id="' +
        escapeAttr(s.id) +
        '" /></label>';
      if (hasIndPdf) {
        html +=
          '<span class="cm-activity-pdf-name">' +
          escapeHtml(rec.fileName) +
          '</span><button type="button" class="btn-secondary cm-perf-preview-btn" data-activity-preview="' +
          escapeAttr(s.id) +
          '">미리보기</button><button type="button" class="btn-danger cm-activity-pdf-clear" data-activity-pdf-clear="' +
          escapeAttr(s.id) +
          '">삭제</button>';
      }
      html +=
        '</td><td><textarea class="school-filter-select cm-input-text cm-activity-notes" rows="3" maxlength="4000" placeholder="활동 특기사항" data-activity-notes data-student-id="' +
        escapeAttr(s.id) +
        '">' +
        escapeHtml(rec.notes || "") +
        "</textarea></td></tr>";
    });
    html += "</tbody></table></div>";
    host.innerHTML = html;
  }

  function handleActivityStudentPdfUpload(fileInput) {
    var classId = ui.activityRecordClassId;
    var activityId = ui.activityRecordActivityId;
    var studentId = fileInput.getAttribute("data-student-id");
    var f = fileInput.files && fileInput.files[0];
    fileInput.value = "";
    if (!classId || !activityId || !studentId || !f) return;
    if (!isPdfUploadFile(f)) {
      toast("PDF 파일만 업로드할 수 있습니다.");
      return;
    }
    if (f.size > PDF_MAX_BYTES) {
      toast("PDF는 " + pdfMaxSizeLabel() + " 이하만 업로드할 수 있습니다.");
      return;
    }
    if (!window.indexedDB) {
      toast("이 브라우저는 PDF 저장(IndexedDB)을 지원하지 않습니다.");
      return;
    }
    toast("PDF 업로드 중…");
    var reader = new FileReader();
    reader.onload = function () {
      var buf = reader.result;
      var data = classDataFor(classId);
      var prev = getActivityRecord(data, activityId, studentId);
      var refKey = pdfRefActStudent(classId, activityId, studentId);
      if (prev && prev.fileRef && prev.fileRef !== refKey) {
        idbDeletePdfKey(prev.fileRef);
      }
      idbPutPdfBuffer(refKey, buf)
        .then(function () {
          if (
            !saveActivityRecord(classId, activityId, studentId, {
              fileName: f.name,
              fileMime: f.type || "application/pdf",
              fileRef: refKey,
            })
          ) {
            idbDeletePdfKey(refKey);
            toast(storageQuotaErrorHint({ name: "QuotaExceededError" }));
            return;
          }
          toast("PDF를 저장했습니다.");
          renderActivityStudentRecords();
        })
        .catch(function (err) {
          toast(storageQuotaErrorHint(err));
        });
    };
    reader.onerror = function () {
      toast("파일을 읽지 못했습니다.");
    };
    reader.readAsArrayBuffer(f);
  }

  var activityPdfPreviewUrl = null;

  function closeActivityPdfPreview() {
    var frame = document.getElementById("activityPdfPreviewFrame");
    if (frame) frame.src = "about:blank";
    if (activityPdfPreviewUrl) {
      URL.revokeObjectURL(activityPdfPreviewUrl);
      activityPdfPreviewUrl = null;
    }
    closeModal("activityPdfPreviewModal");
  }

  function openActivityStudentPdfPreview(studentId) {
    var classId = ui.activityRecordClassId;
    var activityId = ui.activityRecordActivityId;
    if (!classId || !activityId || !studentId) return;
    var student = studentById(classId, studentId);
    var data = classDataFor(classId);
    var rec = getActivityRecord(data, activityId, studentId);
    if (!hasPdfStored(rec)) {
      toast("업로드된 PDF가 없습니다.");
      return;
    }
    var titleEl = document.getElementById("activityPdfPreviewTitle");
    var frame = document.getElementById("activityPdfPreviewFrame");
    if (!frame) return;
    if (titleEl) {
      titleEl.textContent = (student ? studentLabel(student, classId) : "학생") + " · PDF";
    }
    if (activityPdfPreviewUrl) {
      URL.revokeObjectURL(activityPdfPreviewUrl);
      activityPdfPreviewUrl = null;
    }
    getPdfStoredBytes(rec).then(function (bytes) {
      var data = clonePdfBytesForViewer(bytes);
      if (!data) {
        toast("PDF 파일을 찾을 수 없습니다. 다시 업로드하세요.");
        return;
      }
      var blob = new Blob([data], { type: rec.fileMime || "application/pdf" });
      activityPdfPreviewUrl = URL.createObjectURL(blob);
      frame.src = activityPdfPreviewUrl;
      openModal("activityPdfPreviewModal");
    });
  }

  function renderActivity() {
    fillActivitySubjectSelect();
    setActivityCreateFormEnabled(!!ui.activitySubject);
    renderActivityList();
    fillActivityRecordClassSelect();
    fillActivityRecordActivitySelect();
    renderActivityBulkPageAssign();
    renderActivityStudentRecords();
  }

  /* ——— 학생 개별 관리 ——— */
  function renderStudentIndividual() {
    fillClassSelect(els.siClassSelect, ui.siClassId);
    ui.siClassId = els.siClassSelect ? els.siClassSelect.value || null : null;
    ui.reviewClassId = ui.siClassId;
    if (ui.studentIndividualOpenId && !studentById(ui.siClassId, ui.studentIndividualOpenId)) {
      ui.studentIndividualOpenId = null;
    }
    renderStudentIndividualButtons();
    syncStudentIndividualViews();
  }

  function syncStudentIndividualViews() {
    if (!els.studentIndividualListView || !els.studentIndividualDetailView) return;
    var open = ui.studentIndividualOpenId && studentById(ui.siClassId, ui.studentIndividualOpenId);
    els.studentIndividualListView.hidden = false;
    els.studentIndividualDetailView.hidden = !open;
    if (open) renderStudentIndividualDetail(ui.studentIndividualOpenId);
  }

  function updateStudentIndividualPickSelection() {
    if (!els.studentIndividualButtonHost) return;
    els.studentIndividualButtonHost.querySelectorAll("button.cm-student-individual-pick").forEach(function (b) {
      var id = b.getAttribute("data-si-pick");
      var on = !!(id && ui.studentIndividualOpenId && String(id) === String(ui.studentIndividualOpenId));
      b.classList.toggle("is-selected", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function renderStudentIndividualButtons() {
    if (!els.studentIndividualButtonHost) return;
    var classId = ui.siClassId;
    var list = studentsSorted(classId);
    els.studentIndividualButtonHost.innerHTML = "";
    if (els.studentIndividualEmpty) els.studentIndividualEmpty.hidden = list.length > 0;
    if (!classId) {
      if (els.studentIndividualEmpty) {
        els.studentIndividualEmpty.hidden = false;
        els.studentIndividualEmpty.textContent = "클래스를 선택하세요.";
      }
      return;
    }
    list.forEach(function (s) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "btn-secondary cm-student-individual-pick";
      b.setAttribute("role", "listitem");
      b.setAttribute("data-si-pick", s.id);
      b.setAttribute("aria-pressed", "false");
      b.textContent = studentListDisplayLabel(s, classId);
      els.studentIndividualButtonHost.appendChild(b);
    });
    updateStudentIndividualPickSelection();
  }

  function toggleStudentIndividual(studentId) {
    if (!studentId) return;
    if (ui.studentIndividualOpenId === studentId) {
      ui.studentIndividualOpenId = null;
    } else {
      ui.studentIndividualOpenId = studentId;
      ui.studentIndividualPanelTab = "basic";
      ui.siPerfAssessmentId = null;
      ui.siActivityId = null;
    }
    renderStudentIndividualButtons();
    updateStudentIndividualPickSelection();
    syncStudentIndividualViews();
    if (ui.studentIndividualOpenId && els.studentIndividualDetailView) {
      requestAnimationFrame(function () {
        els.studentIndividualDetailView.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
  }

  function setStudentIndividualPanel(tab) {
    ui.studentIndividualPanelTab = tab;
    var root = els.studentIndividualDetailHost && els.studentIndividualDetailHost.querySelector(".cm-student-individual-composite");
    if (!root) return;
    root.querySelectorAll(".cm-roster-index-tab[data-si-folder]").forEach(function (btn) {
      var on = btn.getAttribute("data-si-folder") === tab;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    root.querySelectorAll("[data-si-panel]").forEach(function (pane) {
      pane.hidden = pane.getAttribute("data-si-panel") !== tab;
    });
    if (tab === "performance") renderSiPerfPanel(ui.siClassId, ui.studentIndividualOpenId);
    if (tab === "activity") renderSiActivityPanel(ui.siClassId, ui.studentIndividualOpenId);
    if (tab === "review") renderSiReviewPanel(ui.siClassId, ui.studentIndividualOpenId);
  }

  function renderSiBasicPanel(host, classId, studentId) {
    if (!host) return;
    var s = studentById(classId, studentId);
    var data = classDataFor(classId);
    if (!s || !data) {
      host.innerHTML = '<p class="cm-empty-hint">학생을 찾을 수 없습니다.</p>';
      return;
    }
    var obs = (data.observations || [])
      .filter(function (o) {
        return o.studentId === studentId;
      })
      .sort(function (a, b) {
        return String(b.createdAt).localeCompare(String(a.createdAt));
      });
    var html =
      '<div class="cm-si-basic-block"><h3 class="cm-si-basic-block__title">진로 · 특기사항</h3>' +
      '<div class="form-grid cm-form-grid-2">' +
      '<label class="school-filter-field"><span class="school-filter-label">희망 진로</span><input type="text" class="school-filter-select cm-input-text" id="siCareerField" maxlength="200" value="' +
      escapeAttr(s.career || "") +
      '" /></label>' +
      '<label class="school-filter-field cm-span-2"><span class="school-filter-label">특이사항</span><input type="text" class="school-filter-select cm-input-text" id="siNotesField" maxlength="500" value="' +
      escapeAttr(s.notes || "") +
      '" /></label></div></div>';
    html += '<div class="cm-si-basic-block"><h3 class="cm-si-basic-block__title">교사 관찰 기록</h3>';
    html +=
      '<label class="school-filter-field"><span class="school-filter-label">새 관찰 기록</span><textarea class="school-filter-select cm-input-text" id="siObsBody" rows="4" maxlength="2000" placeholder="수업 활동에서 보인 모습을 자유롭게 기록하세요."></textarea></label>' +
      '<div class="cm-form-actions"><button type="button" class="primary-btn" id="siObsAddBtn">기록 추가</button></div>';
    html += '<ul class="cm-mate-obs-items">';
    if (!obs.length) {
      html += '<li class="cm-empty-hint">아직 기록이 없습니다.</li>';
    } else {
      obs.forEach(function (o) {
        var when = o.createdAt ? new Date(o.createdAt).toLocaleString("ko-KR") : "";
        html +=
          '<li class="cm-mate-obs-item"><div class="cm-mate-obs-item__meta"><span>' +
          escapeHtml(when) +
          '</span><button type="button" class="btn-danger" data-si-obs-del="' +
          escapeAttr(o.id) +
          '">삭제</button></div><p class="cm-mate-obs-item__body">' +
          escapeHtml(o.body || "") +
          "</p></li>";
      });
    }
    html += "</ul></div>";
    host.innerHTML = html;
  }

  function renderSiPerfPanel(classId, studentId) {
    var host = document.getElementById("siPanelPerformance");
    if (!host) return;
    var c = classById(classId);
    var subject = c ? (c.subject || "").trim() : "";
    if (!subject) {
      host.innerHTML = '<p class="cm-empty-hint">클래스에 과목이 없습니다.</p>';
      return;
    }
    var assessments = subjectAssessments(subject);
    var aid = ui.siPerfAssessmentId;
    if (aid && !assessments.some(function (a) {
      return a.id === aid;
    })) {
      aid = ui.siPerfAssessmentId = null;
    }
    if (!aid && assessments.length) aid = ui.siPerfAssessmentId = assessments[0].id;
    var html = '<label class="school-filter-field"><span class="school-filter-label">수행평가</span><select class="school-filter-select cm-input-text" id="siPerfAssessmentSelect">';
    if (!assessments.length) {
      html += '<option value="">개설된 수행평가 없음</option>';
    } else {
      assessments.forEach(function (a) {
        html +=
          '<option value="' +
          escapeAttr(a.id) +
          '"' +
          (a.id === aid ? " selected" : "") +
          ">" +
          escapeHtml(a.title) +
          "</option>";
      });
    }
    html += "</select></label>";
    if (!assessments.length) {
      html += '<p class="cm-empty-hint">수행평가 관리 탭에서 먼저 개설하세요.</p>';
      host.innerHTML = html;
      return;
    }
    var assessment = assessments.find(function (a) {
      return a.id === aid;
    });
    var data = classDataFor(classId);
    var upload = normalizePerfUpload(getPerfUpload(data, aid));
    var hasPdf = hasPdfStored(upload);
    var seg = segmentForStudent(upload, studentId);
    var hasRange = seg.startPage && seg.endPage;
    var grade = getPerfGrade(upload, studentId);
    if (assessment && assessment.description) {
      html += '<p class="cm-settings-note">' + escapeHtml(assessment.description) + "</p>";
    }
    html += '<div class="cm-si-perf-view">';
    html +=
      '<p><strong>PDF</strong> ' +
      (hasRange
        ? escapeHtml(seg.startPage) + "~" + escapeHtml(seg.endPage) + "쪽"
        : "배분된 쪽 없음") +
      ' <button type="button" class="btn-secondary cm-perf-preview-btn" data-si-perf-preview' +
      (hasPdf && hasRange ? "" : " disabled") +
      ">미리보기</button></p>";
    html +=
      '<label class="school-filter-field"><span class="school-filter-label">점수</span><input type="number" class="school-filter-select cm-input-text" id="siPerfScore" min="0" max="' +
      (assessment ? assessment.maxScore : 100) +
      '" value="' +
      escapeAttr(grade.score) +
      '" /></label>';
    html += '<div class="cm-si-perf-rating-wrap"><span class="school-filter-label">결과물 평가</span>';
    html += renderClassDetailPerfRatingRadios(aid, studentId, grade.rating).replace(/data-class-detail-perf-rating/g, "data-si-perf-rating");
    html += "</div></div>";
    host.innerHTML = html;
  }

  function renderSiActivityPanel(classId, studentId) {
    var host = document.getElementById("siPanelActivity");
    if (!host) return;
    var c = classById(classId);
    var subject = c ? (c.subject || "").trim() : "";
    if (!subject) {
      host.innerHTML = '<p class="cm-empty-hint">클래스에 과목이 없습니다.</p>';
      return;
    }
    var activities = subjectActivities(subject);
    var actId = ui.siActivityId;
    if (actId && !activities.some(function (a) {
      return a.id === actId;
    })) {
      actId = ui.siActivityId = null;
    }
    if (!actId && activities.length) actId = ui.siActivityId = activities[0].id;
    var html = '<label class="school-filter-field"><span class="school-filter-label">수업활동</span><select class="school-filter-select cm-input-text" id="siActivitySelect">';
    if (!activities.length) {
      html += '<option value="">개설된 수업활동 없음</option>';
    } else {
      activities.forEach(function (a) {
        html +=
          '<option value="' +
          escapeAttr(a.id) +
          '"' +
          (a.id === actId ? " selected" : "") +
          ">" +
          escapeHtml(a.title) +
          "</option>";
      });
    }
    html += "</select></label>";
    if (!activities.length) {
      html += '<p class="cm-empty-hint">수업활동 관리 탭에서 먼저 개설하세요.</p>';
      host.innerHTML = html;
      return;
    }
    var activity = activities.find(function (a) {
      return a.id === actId;
    });
    var data = classDataFor(classId);
    var rec = getActivityRecord(data, actId, studentId) || {};
    var bulk = getActivityBulkUpload(data, actId);
    var bulkSeg = bulk ? segmentForStudent(bulk, studentId) : { startPage: "", endPage: "" };
    var hasBulkRange = bulkSeg.startPage && bulkSeg.endPage;
    var hasIndPdf = hasPdfStored(rec);
    if (activity && activity.description) {
      html += '<p class="cm-settings-note">' + escapeHtml(activity.description) + "</p>";
    }
    html += '<div class="cm-si-activity-view">';
    if (hasBulkRange) {
      html +=
        '<p><strong>스캔 PDF</strong> ' +
        escapeHtml(bulkSeg.startPage) +
        "~" +
        escapeHtml(bulkSeg.endPage) +
        '쪽 <button type="button" class="btn-secondary cm-perf-preview-btn" data-si-activity-bulk-preview>보기</button></p>';
    }
    if (hasIndPdf) {
      html +=
        '<p><strong>개별 PDF</strong> ' +
        escapeHtml(rec.fileName || "PDF") +
        ' <button type="button" class="btn-secondary cm-perf-preview-btn" data-si-activity-preview>미리보기</button></p>';
    } else if (!hasBulkRange) {
      html += '<p class="cm-empty-hint">등록된 PDF가 없습니다.</p>';
    }
    html +=
      '<label class="school-filter-field cm-span-2"><span class="school-filter-label">활동 특기사항 · 교사 기록</span><textarea class="school-filter-select cm-input-text" id="siActivityNotes" rows="4" maxlength="4000">' +
      escapeHtml(rec.notes || "") +
      "</textarea></label></div>";
    host.innerHTML = html;
  }

  function renderSiReviewPanel(classId, studentId) {
    var host = document.getElementById("siPanelReview");
    if (!host) return;
    var area = classAreaOf(classId);
    if (!area) {
      host.innerHTML = '<p class="cm-empty-hint">클래스 개설 시 영역을 선택해 주세요.</p>';
      return;
    }
    if (!isStructuredReviewArea(area)) {
      host.innerHTML = structuredReviewComingSoonHtml(area);
      return;
    }
    host.innerHTML =
      '<div class="cm-mate-structured-review cm-si-structured-review"><div id="siStructuredReviewForm"></div>' +
      '<div class="cm-form-actions cm-mate-review-save-row"><button type="button" class="primary-btn" id="siStructuredReviewSave">총평 저장</button></div></div>';
    renderStructuredReviewForm(document.getElementById("siStructuredReviewForm"), classId, studentId);
  }

  function renderStudentIndividualDetail(studentId) {
    var classId = ui.siClassId;
    var s = studentById(classId, studentId);
    if (!els.studentIndividualDetailHost) return;
    if (!s) {
      ui.studentIndividualOpenId = null;
      syncStudentIndividualViews();
      return;
    }
    var host = els.studentIndividualDetailHost;
    host.innerHTML = "";
    var work = document.createElement("div");
    work.className = "card cm-card cm-roster-work cm-roster-work--indexed cm-student-individual-composite";

    var tabRow = document.createElement("div");
    tabRow.className = "cm-roster-index-row";
    tabRow.setAttribute("role", "tablist");
    tabRow.setAttribute("aria-label", "학생 개별 구역");

    var basicLabel = studentListDisplayLabel(s, classId);

    var tabsDef = [
      { id: "basic", label: basicLabel },
      { id: "performance", label: "수행평가" },
      { id: "activity", label: "수업활동" },
      { id: "review", label: "학생 총평" },
    ];
    tabsDef.forEach(function (td) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cm-roster-index-tab";
      btn.setAttribute("data-si-folder", td.id);
      btn.setAttribute("role", "tab");
      btn.textContent = td.label;
      btn.addEventListener("click", function () {
        setStudentIndividualPanel(td.id);
      });
      tabRow.appendChild(btn);
    });
    work.appendChild(tabRow);

    var panelWrap = document.createElement("div");
    panelWrap.className = "cm-roster-index-panel";

    function appendPanel(panelId) {
      var p = document.createElement("div");
      p.className = "cm-roster-section";
      p.id = "siPanel" + panelId.charAt(0).toUpperCase() + panelId.slice(1);
      p.setAttribute("data-si-panel", panelId);
      p.setAttribute("role", "tabpanel");
      panelWrap.appendChild(p);
      return p;
    }

    var pBasic = appendPanel("basic");
    appendPanel("performance");
    appendPanel("activity");
    appendPanel("review");

    work.appendChild(panelWrap);
    host.appendChild(work);
    renderSiBasicPanel(pBasic, classId, studentId);
    setStudentIndividualPanel(ui.studentIndividualPanelTab || "basic");
  }

  function bindStudentIndividualEvents() {
    if (!els.studentIndividualButtonHost || els.studentIndividualButtonHost._siBound) return;
    els.studentIndividualButtonHost._siBound = true;
    els.studentIndividualButtonHost.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-si-pick]");
      if (!btn) return;
      toggleStudentIndividual(btn.getAttribute("data-si-pick"));
    });

    if (els.siClassSelect) {
      els.siClassSelect.addEventListener("change", function () {
        ui.siClassId = els.siClassSelect.value || null;
        ui.reviewClassId = ui.siClassId;
        ui.studentIndividualOpenId = null;
        ui.siPerfAssessmentId = null;
        ui.siActivityId = null;
        renderStudentIndividual();
      });
    }

    if (!els.studentIndividualDetailHost || els.studentIndividualDetailHost._siBound) return;
    els.studentIndividualDetailHost._siBound = true;

    els.studentIndividualDetailHost.addEventListener("blur", function (e) {
      var classId = ui.siClassId;
      var sid = ui.studentIndividualOpenId;
      if (!classId || !sid) return;
      if (e.target.id === "siCareerField") saveStudentField(classId, sid, "career", e.target.value);
      if (e.target.id === "siNotesField") saveStudentField(classId, sid, "notes", e.target.value);
      if (e.target.id === "siActivityNotes") {
        var actId = ui.siActivityId;
        if (actId) saveActivityRecord(classId, actId, sid, { notes: e.target.value.trim() });
      }
    }, true);

    els.studentIndividualDetailHost.addEventListener("change", function (e) {
      var classId = ui.siClassId;
      var sid = ui.studentIndividualOpenId;
      if (!classId || !sid) return;
      if (e.target.id === "siPerfAssessmentSelect") {
        ui.siPerfAssessmentId = e.target.value || null;
        renderSiPerfPanel(classId, sid);
      }
      if (e.target.id === "siActivitySelect") {
        ui.siActivityId = e.target.value || null;
        renderSiActivityPanel(classId, sid);
      }
      var ratingInp = e.target.closest("[data-si-perf-rating]");
      if (ratingInp && ratingInp.checked) {
        var aid = ui.siPerfAssessmentId;
        if (aid) savePerfGrade(classId, aid, sid, { rating: ratingInp.value });
      }
    });

    els.studentIndividualDetailHost.addEventListener("click", function (e) {
      var classId = ui.siClassId;
      var sid = ui.studentIndividualOpenId;
      if (!classId || !sid) return;
      if (e.target.id === "siObsAddBtn") {
        var bodyEl = document.getElementById("siObsBody");
        var body = bodyEl ? bodyEl.value.trim() : "";
        if (!body) {
          toast("기록 내용을 입력하세요.");
          return;
        }
        var dataO = classDataFor(classId);
        if (!dataO.observations) dataO.observations = [];
        dataO.observations.push({
          id: uid(),
          studentId: sid,
          body: body,
          createdAt: new Date().toISOString(),
        });
        persist();
        if (bodyEl) bodyEl.value = "";
        renderSiBasicPanel(document.getElementById("siPanelBasic"), classId, sid);
        toast("기록을 추가했습니다.");
        return;
      }
      var obsDel = e.target.closest("[data-si-obs-del]");
      if (obsDel) {
        var oid = obsDel.getAttribute("data-si-obs-del");
        var dataObs = classDataFor(classId);
        dataObs.observations = dataObs.observations.filter(function (o) {
          return o.id !== oid;
        });
        persist();
        renderSiBasicPanel(document.getElementById("siPanelBasic"), classId, sid);
        return;
      }
      if (e.target.closest("[data-si-perf-preview]") && !e.target.disabled) {
        openPerfStudentPreview(sid, classId, ui.siPerfAssessmentId);
        return;
      }
      if (e.target.closest("[data-si-activity-bulk-preview]")) {
        var prevClass = ui.activityRecordClassId;
        var prevAct = ui.activityRecordActivityId;
        ui.activityRecordClassId = classId;
        ui.activityRecordActivityId = ui.siActivityId;
        openActivityBulkStudentPreview(sid);
        ui.activityRecordClassId = prevClass;
        ui.activityRecordActivityId = prevAct;
        return;
      }
      if (e.target.closest("[data-si-activity-preview]")) {
        var prevC = ui.activityRecordClassId;
        var prevA = ui.activityRecordActivityId;
        ui.activityRecordClassId = classId;
        ui.activityRecordActivityId = ui.siActivityId;
        openActivityStudentPdfPreview(sid);
        ui.activityRecordClassId = prevC;
        ui.activityRecordActivityId = prevA;
        return;
      }
      if (e.target.id === "siStructuredReviewSave") {
        var specs = reviewSpecsForArea(classAreaOf(classId));
        var data = classDataFor(classId);
        if (!specs || !data) return;
        saveStructuredEvalFromDom(data, sid, specs, document.getElementById("siStructuredReviewForm"));
        toast("총평을 저장했습니다.");
      }
    });

    els.studentIndividualDetailHost.addEventListener("blur", function (e) {
      if (e.target.id !== "siPerfScore") return;
      var classId = ui.siClassId;
      var sid = ui.studentIndividualOpenId;
      var aid = ui.siPerfAssessmentId;
      if (!classId || !sid || !aid) return;
      var v = e.target.value.trim();
      savePerfGrade(classId, aid, sid, { score: v === "" ? "" : Number(v) });
    }, true);
  }

  /* ——— 포트폴리오 ——— */
  var PORTFOLIO_AI_PROMPT = [
    "■ 사용 방법",
    "1) 첨부: 해당 학생 포트폴리오 PDF 전체",
    "2) 추가 첨부(있으면): 수행평가·수업활동 학생 결과물 스캔 PDF/이미지(손글씨 포함)",
    "3) 아래 「■ 교사 입력란」만 실제 값으로 채운 뒤, 프롬프트 전체를 AI에 붙여 넣기",
    "4) 출력 후 NEIS 기준 1500바이트 이내인지 확인",
    "",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "■ 교사 입력란 (여기만 수정)",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "교과명: ",
    "학생명: ",
    "학번: ",
    "이번 세특에서 강조할 교과 역량(선택, 2~3개): ",
    "",
    "※ 위 「교과명」을 이후 문장 전체에서 자동으로 사용하세요. 아래 본문의 “이 교과”는 모두 위에 적은 교과명을 가리킵니다.",
    "",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "【마스터 프롬프트 — 아래부터 AI에 붙여 넣기】",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "",
    "당신은 고등학교 「교사 입력란」에 적힌 교과명 담당 교사의 보조자입니다.",
    "첨부한 해당 학생의 포트폴리오 PDF와, 있다면 수행평가·수업활동 결과물 스캔(손글씨 포함)을 모두 읽고,",
    "이 학생 1명에 대한 이 교과 세부능력 및 특기사항 초안을 작성하세요.",
    "세특 제목·본문에 쓸 과목명은 반드시 「교사 입력란」의 교과명과 동일하게 하세요.",
    "",
    "■ 반드시 지킬 규칙",
    "1) 분량: 최종 본문은 NEIS 기준 1500바이트 이내(초과 금지). 작성 후 바이트 수를 계산해 보고, 초과 시 압축·삭제하여 다시 제시하세요. (학교가 EUC-KR/UTF-8 중 무엇을 쓰는지 모르면 두 기준 모두 표기해 주세요.)",
    "2) 개별화: 반·학년 공통 문장, “모든 학생”, “대체로”, “일부 학생” 같은 표현 금지. 이 학생만의 근거로 쓸 것.",
    "3) 근거 우선순위(반드시 반영):",
    "   (가) 교사 관찰 기록 — 수업 태도·참여·성장·특이 행동",
    "   (나) 학생 총평 — 영역별 점수·영역별 기재·종합의견에서 드러나는 강점·보완점",
    "   (다) 수행평가 — 명칭별 점수·결과물 평가·설명과 연결된 역량 (스캔이 있으면 손글씨·도식·표·오답·수정 흔적까지 읽고 반영)",
    "   (라) 수업활동 — 활동 특기사항·결과물·스캔 내용 (있을 때만)",
    "4) 스캔·손글씨: 첨부 PDF/이미지에서 글씨·도표·그림·밑줄·수정을 최대한 해석하세요. 판독이 불확실하면 “○○로 보이나 확인 필요”라고 표시하고, 확실한 내용만 세특에 넣으세요. 추측으로 사실을 만들지 마세요.",
    "5) 교과 연계: 모든 문장이 이 교과 교육과정·수업 목표·역량과 연결되게 쓸 것. 입력란에 역량을 적었으면 그것을 우선 반영하고, 비어 있으면 교과명에 맞는 핵심 역량을 스스로 정해 일관되게 사용하세요.",
    "6) 문체: 교사가 학생부에 기록하는 문체. 존댓말·감탄·이모지·따옴표 남용·AI 티 나는 말(“종합하면”, “두드러집니다”) 최소화. 과거 학기 관찰형 서술(“~하려 하였다”, “~을 보였다”, “~을 드러내었다”).",
    "7) 금지: 가정·가족·신상 추측, 다른 학생과 비교, 평가 점수만 나열, 수행평가 제목만 나열, 관찰에 없는 수상·대회 지어내기.",
    "8) 구성: 아래 4단락 구조를 지키되, 내용이 없는 항목은 생략하고 다른 단락으로 균형 맞출 것.",
    "   ① 수업 참여·태도·성실 (교사 관찰 + 총평 중 태도 영역)",
    "   ② 이 교과 지식·개념·사고 (총평 영역별 점수·기재 + 수업 이해)",
    "   ③ 수행평가·탐구·결과물 (평가별로 구체적 행동·결과, 스캔 근거 포함)",
    "   ④ 수업활동·협력·성장 (활동 특기사항·관찰·종합의견)",
    "",
    "■ 작업 순서 (출력 형식)",
    "",
    "[1단계: 내부 분석 — 교사 확인용, 세특 본문에 넣지 말 것]",
    "- 포트폴리오에서 확인한 사실만 bullet로 정리",
    "  · 기본정보(희망진로·특이사항은 세특에 필요할 때만 간접 반영)",
    "  · 교사 관찰: 날짜·핵심 내용 요약",
    "  · 학생 총평: 영역별 높은/낮은 문항, 영역별 기재, 종합의견 요지",
    "  · 수행평가: (명칭) 점수·평가·결과물에서 본 역량 + 스캔에서 읽은 내용(손글씨 판독 결과)",
    "  · 수업활동: (명칭) 특기사항·결과물 요약",
    "- 근거가 부족한 주장은 “근거 부족”으로 표시",
    "",
    "[2단계: 세특 초안]",
    "- 위 분석만 근거로 이 교과 세부능력 및 특기사항 본문 작성",
    "- 1500바이트 이내",
    "",
    "[3단계: 검수]",
    "- 바이트 수: (EUC-KR) ___ / (UTF-8) ___",
    "- 개별화 체크: 이 학생만의 표현인지",
    "- 과장·추측·타 학생 비교 여부",
    "- 수정본(필요 시 1회만) 제시",
    "",
    "지금 첨부한 자료만 사용하세요. 자료에 없는 내용은 쓰지 마세요.",
    "",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "【추가 지시 — 필요 시 함께 붙여 넣기】",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "",
    "수행평가 스캔이 많으면: 각 수행평가마다 “무엇을 했는지 → 어떤 역량이 드러났는지” 2문장씩 연결해 포함할 것.",
    "",
    "— 손글씨·스캔 PDF를 별도 첨부할 때 —",
    "첨부 2~N번 파일은 수행평가·수업활동 학생 결과물 스캔입니다.",
    "① 각 파일이 포트폴리오의 어느 수행평가/활동에 해당하는지 먼저 매칭하세요.",
    "② 손글씨는 문장 단위로 전사(가능한 범위) 후, 세특에는 “전사 전체”가 아니라 이 교과 역량으로 해석된 관찰만 넣으세요.",
    "③ 그림·지도·그래프·표가 있으면 그것이 보여 주는 사고를 이 교과 역량과 연결하세요.",
    "④ 판독 불가 구간은 세특에 넣지 말고 [1단계]에만 “판독 불가”로 남기세요.",
    "",
    "— 1500바이트 초과 시 —",
    "지금 초안이 1500바이트를 초과합니다.",
    "의미·개별화·근거(관찰·총평·수행·활동)는 최대한 유지하고,",
    "중복 형용사·일반론만 줄여 1500바이트 이하로 한 번 더 작성해 주세요.",
    "수정 전·후 바이트 수를 표시하세요.",
  ].join("\n");

  function perfRatingLabelByValue(value) {
    var found = PERF_RATINGS.find(function (r) {
      return r.value === String(value);
    });
    return found ? found.label : "";
  }

  function downloadBlobAsFile(blob, filename) {
    var a = document.createElement("a");
    var u = URL.createObjectURL(blob);
    a.href = u;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(u);
    }, 2000);
  }

  function sanitizePortfolioFilePart(name) {
    var t = String(name || "student")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    return t || "student";
  }

  function portfolioCoverTitleText(s, classId) {
    if (!s) return "포트폴리오";
    return studentListDisplayLabel(s, classId) + " 포트폴리오";
  }

  function pfReadinessZones(classId, studentId) {
    var c = classById(classId);
    var subject = c ? (c.subject || "").trim() : "";
    var data = classDataFor(classId);
    var zones = [0, 0, 0, 0];
    if (!data) return zones;
    subjectAssessments(subject).forEach(function (a) {
      var up = getPerfUpload(data, a.id);
      if (!up) return;
      var seg = segmentForStudent(up, studentId);
      var g = getPerfGrade(up, studentId);
      if ((seg.startPage && seg.endPage) || (g.score !== "" && g.score != null) || g.rating) zones[0] = 1;
    });
    subjectActivities(subject).forEach(function (a) {
      var rec = getActivityRecord(data, a.id, studentId);
      var bulk = getActivityBulkUpload(data, a.id);
      var bseg = bulk ? segmentForStudent(bulk, studentId) : { startPage: "", endPage: "" };
      if ((rec && (rec.notes || hasPdfStored(rec))) || (bseg.startPage && bseg.endPage)) zones[1] = 1;
    });
    if (
      data.observations.some(function (o) {
        return o.studentId === studentId;
      })
    ) {
      zones[2] = 1;
    }
    var area = classAreaOf(classId);
    if (isStructuredReviewArea(area)) {
      var specs = reviewSpecsForArea(area);
      var ev = getStructuredEval(data, studentId, specs);
      var has =
        (ev.overall && ev.overall.trim()) ||
        ev.areas.some(function (ar) {
          return (ar.note && ar.note.trim()) || ar.scores.some(function (sc) {
            return sc != null;
          });
        });
      if (has) zones[3] = 1;
    } else {
      var resp = surveyResponseFor(classId, studentId);
      if (resp) {
        var hasAns =
          (resp.teacherReview && resp.teacherReview.trim()) ||
          (resp.answers &&
            Object.keys(resp.answers).some(function (k) {
              return String(resp.answers[k] || "").trim();
            }));
        if (hasAns) zones[3] = 1;
      }
    }
    return zones;
  }

  function pfReadinessPct(zones) {
    var n = 0;
    zones.forEach(function (z) {
      if (z) n++;
    });
    return Math.round((n / PF_READINESS_ZONE_COUNT) * 100);
  }

  function portfolioProfileRow(label, val) {
    var v = String(val != null ? val : "").trim();
    return (
      '<div class="pf-profile-row">' +
      '<div class="pf-profile-row__label">' +
      escapeHtml(label) +
      '</div><div class="pf-profile-row__value">' +
      escapeHtml(v || "—") +
      "</div></div>"
    );
  }

  function portfolioFieldLine(label, value) {
    var v = String(value != null ? value : "").trim();
    return portfolioLineHtml(label + ": " + (v || "—"));
  }

  function buildPortfolioProfileHtml(classId, studentId) {
    var s = studentById(classId, studentId);
    if (!s) return "";
    var parts = [];
    parts.push('<section class="pf-sec pf-sec--profile">');
    parts.push('<div class="pf-sec-title">기본 정보</div>');
    parts.push('<div class="pf-profile-grid">');
    parts.push(portfolioProfileRow("학번", studentIdCode(s, classId)));
    parts.push(portfolioProfileRow("이름", s.name));
    parts.push(portfolioProfileRow("희망 진로", s.career));
    parts.push(portfolioProfileRow("특이사항", s.notes));
    parts.push("</div></section>");
    return parts.join("");
  }

  function portfolioPartChecked(inp) {
    return inp && inp.checked;
  }

  function segmentToPageIndices(seg) {
    var start = parseInt(seg.startPage, 10);
    var end = parseInt(seg.endPage, 10);
    if (isNaN(start) || isNaN(end) || start < 1 || end < start) return [];
    var indices = [];
    for (var p = start; p <= end; p++) indices.push(p - 1);
    return indices;
  }

  function portfolioPdfPagesPart(bytes, indices) {
    if (!bytes || !indices.length) return null;
    return { type: "pdfpages", bytes: bytes, indices: indices };
  }

  function portfolioPerfPdfPartsForStudent(classId, studentId) {
    if (!portfolioPartChecked(els.pfIncPerformance)) return Promise.resolve([]);
    var c = classById(classId);
    var subject = c ? (c.subject || "").trim() : "";
    var data = classDataFor(classId);
    var jobs = [];
    subjectAssessments(subject).forEach(function (a) {
      var up = getPerfUpload(data, a.id);
      if (!hasPdfStored(up)) return;
      var indices = segmentToPageIndices(segmentForStudent(up, studentId));
      if (!indices.length) return;
      jobs.push(
        getPdfStoredBytes(up).then(function (bytes) {
          return portfolioPdfPagesPart(bytes, indices);
        })
      );
    });
    return Promise.all(jobs).then(function (arr) {
      return arr.filter(Boolean);
    });
  }

  function portfolioActivityPdfPartsForStudent(classId, studentId) {
    if (!portfolioPartChecked(els.pfIncActivity)) return Promise.resolve([]);
    var c = classById(classId);
    var subject = c ? (c.subject || "").trim() : "";
    var data = classDataFor(classId);
    var jobs = [];
    subjectActivities(subject).forEach(function (a) {
      var bulk = getActivityBulkUpload(data, a.id);
      if (hasPdfStored(bulk)) {
        var bulkIdx = segmentToPageIndices(segmentForStudent(bulk, studentId));
        if (bulkIdx.length) {
          jobs.push(
            getPdfStoredBytes(bulk).then(function (bytes) {
              return portfolioPdfPagesPart(bytes, bulkIdx);
            })
          );
        }
      }
      var rec = getActivityRecord(data, a.id, studentId);
      if (hasPdfStored(rec)) {
        jobs.push(
          getPdfStoredBytes(rec).then(function (bytes) {
            if (!bytes) return null;
            return pdfAllPageIndices(bytes).then(function (indices) {
              return portfolioPdfPagesPart(bytes, indices);
            });
          })
        );
      }
    });
    return Promise.all(jobs).then(function (arr) {
      return arr.filter(Boolean);
    });
  }

  function portfolioLineHtml(line, extraClass) {
    var cls = "pf-line" + (extraClass ? " " + extraClass : "");
    var t = String(line != null ? line : "");
    return '<div class="' + cls + '">' + (t ? escapeHtml(t) : "&#8203;") + "</div>";
  }

  function portfolioLinesFromText(text, lineClass) {
    var raw = String(text != null ? text : "");
    if (!raw.trim()) return portfolioLineHtml("—", lineClass);
    return raw
      .split(/\r?\n/)
      .map(function (ln) {
        return portfolioLineHtml(ln, lineClass);
      })
      .join("");
  }

  function portfolioMultilineBlocksHtml(text) {
    var raw = String(text != null ? text : "").trim();
    if (!raw) {
      return '<div class="pf-block"><div class="pf-line">—</div></div>';
    }
    return raw
      .split(/\n\s*\n/)
      .map(function (para) {
        return '<div class="pf-block">' + portfolioLinesFromText(para) + "</div>";
      })
      .join("");
  }

  function portfolioLabeledLinesHtml(label, text) {
    var body = String(text != null ? text : "").trim();
    var out = portfolioLineHtml(label, "pf-line--label");
    out += portfolioLinesFromText(body || "—");
    return out;
  }

  function buildPortfolioPerformanceSectionHtml(classId, studentId) {
    var c = classById(classId);
    var subject = c ? (c.subject || "").trim() : "";
    var data = classDataFor(classId);
    var list = subjectAssessments(subject);
    var sec = ['<section class="pf-sec"><div class="pf-sec-title">수행평가</div>'];
    if (!list.length) {
      sec.push('<div class="pf-block"><div class="pf-line">개설된 수행평가가 없습니다.</div></div>');
    } else {
      list.forEach(function (a) {
        var up = getPerfUpload(data, a.id);
        var seg = up ? segmentForStudent(up, studentId) : { startPage: "", endPage: "" };
        var g = up ? getPerfGrade(up, studentId) : { score: "", rating: "" };
        var scoreText =
          g.score !== "" && g.score != null ? g.score + "점 (만점 " + a.maxScore + "점)" : "—";
        var ratingText = g.rating ? perfRatingLabelByValue(g.rating) : "—";
        var artifactText =
          seg.startPage && seg.endPage
            ? "스캔 PDF " + seg.startPage + "~" + seg.endPage + "쪽 (아래 첨부)"
            : hasPdfStored(up)
              ? "쪽 배분 없음"
              : "—";
        sec.push('<div class="pf-block">');
        sec.push(portfolioFieldLine("수행평가 명칭", a.title));
        sec.push(portfolioLabeledLinesHtml("설명", a.description || "—"));
        sec.push(portfolioFieldLine("점수", scoreText));
        sec.push(portfolioFieldLine("결과물 평가", ratingText));
        sec.push(portfolioFieldLine("학생 결과물", artifactText));
        sec.push("</div>");
      });
    }
    sec.push("</section>");
    return sec.join("");
  }

  function buildPortfolioActivitySectionHtml(classId, studentId) {
    var c = classById(classId);
    var subject = c ? (c.subject || "").trim() : "";
    var data = classDataFor(classId);
    var list = subjectActivities(subject);
    var sec = ['<section class="pf-sec"><div class="pf-sec-title">수업활동</div>'];
    if (!list.length) {
      sec.push('<div class="pf-block"><div class="pf-line">개설된 수업활동이 없습니다.</div></div>');
    } else {
      list.forEach(function (a) {
        var bulk = getActivityBulkUpload(data, a.id);
        var seg = bulk ? segmentForStudent(bulk, studentId) : { startPage: "", endPage: "" };
        var rec = getActivityRecord(data, a.id, studentId) || {};
        var artifactParts = [];
        if (seg.startPage && seg.endPage) {
          artifactParts.push("스캔 PDF " + seg.startPage + "~" + seg.endPage + "쪽 (아래 첨부)");
        }
        if (hasPdfStored(rec)) {
          artifactParts.push("개별 PDF " + (rec.fileName || "첨부") + " (아래 첨부)");
        }
        var artifactText = artifactParts.length ? artifactParts.join(" · ") : "—";
        sec.push('<div class="pf-block">');
        sec.push(portfolioFieldLine("활동 명칭", a.title));
        sec.push(portfolioLabeledLinesHtml("설명", a.description || "—"));
        sec.push(portfolioLabeledLinesHtml("활동 특기사항", rec.notes || "—"));
        sec.push(portfolioFieldLine("학생 결과물", artifactText));
        sec.push("</div>");
      });
    }
    sec.push("</section>");
    return sec.join("");
  }

  function buildPortfolioObservationsSectionHtml(classId, studentId) {
    var data = classDataFor(classId);
    var obs = (data.observations || [])
      .filter(function (o) {
        return o.studentId === studentId;
      })
      .sort(function (a, b) {
        return String(b.createdAt).localeCompare(String(a.createdAt));
      });
    var sec = ['<section class="pf-sec"><div class="pf-sec-title">교사 관찰 기록</div>'];
    if (!obs.length) {
      sec.push('<div class="pf-block"><div class="pf-line">기록이 없습니다.</div></div>');
    } else {
      obs.forEach(function (o) {
        var when = o.createdAt ? new Date(o.createdAt).toLocaleString("ko-KR") : "";
        sec.push('<div class="pf-block">');
        if (when) sec.push(portfolioLineHtml(when, "pf-line--head"));
        sec.push(portfolioLinesFromText(o.body || "—"));
        sec.push("</div>");
      });
    }
    sec.push("</section>");
    return sec.join("");
  }

  function buildPortfolioReviewSectionHtml(classId, studentId) {
    var data = classDataFor(classId);
    var area = classAreaOf(classId);
    if (isStructuredReviewArea(area)) {
      var specs = reviewSpecsForArea(area);
      var ev = getStructuredEval(data, studentId, specs);
      var parts = ['<section class="pf-sec pf-sec--eval"><div class="pf-sec-title">학생 총평 · ' + escapeHtml(area) + "</div>"];
      specs.forEach(function (spec, a) {
        var ar = ev.areas[a] || { scores: [], note: "" };
        parts.push('<div class="pf-eval-area">');
        parts.push('<div class="pf-eval-area-title">' + escapeHtml("영역: " + spec.title) + "</div>");
        spec.questions.forEach(function (qtext, q) {
          var sc = ar.scores[q];
          parts.push('<div class="pf-eval-q">');
          parts.push(
            '<div class="pf-eval-qhead">' + escapeHtml("문항 " + (q + 1) + ". " + qtext) + "</div>"
          );
          parts.push(
            '<div class="pf-eval-score">' + escapeHtml(sc != null ? "문항별 점수: " + sc + "점" : "문항별 점수: —") + "</div>"
          );
          parts.push("</div>");
        });
        parts.push('<div class="pf-eval-area-note-label">영역별 기재 내용</div>');
        parts.push('<div class="pf-eval-area-note">' + portfolioLinesFromText((ar.note || "").trim() || "—") + "</div>");
        parts.push("</div>");
      });
      parts.push('<div class="pf-eval-overall">');
      parts.push('<div class="pf-eval-overall-title">종합의견</div>');
      parts.push('<div class="pf-eval-overall-body">' + portfolioLinesFromText((ev.overall || "").trim() || "—") + "</div>");
      parts.push("</div></section>");
      return parts.join("");
    }
    var resp = surveyResponseFor(classId, studentId);
    var parts = ['<section class="pf-sec"><div class="pf-sec-title">학생 총평</div>'];
    if (!resp || !data.survey.questions.length) {
      parts.push('<div class="pf-block"><div class="pf-line">없음</div></div>');
    } else {
      if (data.survey.title || data.survey.intro) {
        parts.push('<div class="pf-block">');
        if (data.survey.title) parts.push(portfolioLineHtml(data.survey.title, "pf-line--head"));
        if (data.survey.intro) parts.push(portfolioLinesFromText(data.survey.intro));
        parts.push("</div>");
      }
      data.survey.questions.forEach(function (q, idx) {
        var ans = (resp.answers && resp.answers[q.id]) || "";
        parts.push('<div class="pf-block">');
        parts.push(portfolioLineHtml("Q" + (idx + 1) + ". " + q.text, "pf-line--head"));
        parts.push(portfolioLinesFromText(ans || "(미응답)"));
        parts.push("</div>");
      });
      if (resp.teacherReview) {
        parts.push('<div class="pf-block">');
        parts.push(portfolioLineHtml("교사 총평", "pf-line--head"));
        parts.push(portfolioLinesFromText(resp.teacherReview));
        parts.push("</div>");
      }
    }
    parts.push("</section>");
    return parts.join("");
  }

  function mergePortfolioHtmlDocs(htmlList) {
    var pfDoc = document.createElement("div");
    pfDoc.className = "pf-doc";
    (htmlList || []).forEach(function (html) {
      var tmp = document.createElement("div");
      tmp.innerHTML = String(html || "");
      var doc = tmp.querySelector(".pf-doc");
      if (!doc) return;
      doc.querySelectorAll(".pf-page").forEach(function (page) {
        pfDoc.appendChild(page.cloneNode(true));
      });
    });
    return pfDoc.outerHTML;
  }

  function buildPortfolioOrderedParts(classId, studentId) {
    var s = studentById(classId, studentId);
    if (!s) {
      return Promise.resolve([
        {
          type: "html",
          pagesHtml:
            '<div class="pf-doc"><div class="pf-page"><div class="pf-block"><div class="pf-line">학생을 찾을 수 없습니다.</div></div></div></div>',
        },
      ]);
    }
    var hasSection =
      portfolioPartChecked(els.pfIncPerformance) ||
      portfolioPartChecked(els.pfIncActivity) ||
      portfolioPartChecked(els.pfIncObservations) ||
      portfolioPartChecked(els.pfIncReview);
    var head =
      '<h2 class="pf-doc-title">' +
      escapeHtml(portfolioCoverTitleText(s, classId)) +
      '</h2><p class="pf-meta">' +
      escapeHtml(new Date().toLocaleString("ko-KR")) +
      "</p>";
    var profileHtml = buildPortfolioProfileHtml(classId, studentId);

    if (!hasSection) {
      return Promise.resolve([
        {
          type: "html",
          pagesHtml:
            '<div class="pf-doc"><div class="pf-page pf-page--cover">' +
            head +
            profileHtml +
            '<div class="pf-block"><div class="pf-line">포트폴리오에 포함할 영역을 하나 이상 선택하세요.</div></div></div></div>',
        },
      ]);
    }

    return portfolioPerfPdfPartsForStudent(classId, studentId).then(function (perfPdfParts) {
      return portfolioActivityPdfPartsForStudent(classId, studentId).then(function (activityPdfParts) {
        var parts = [];
        var pages = [];
        var coverUsed = false;

        function addSectionPage(innerHtml) {
          if (!coverUsed) {
            coverUsed = true;
            pages.push('<div class="pf-page pf-page--cover">' + head + profileHtml + innerHtml + "</div>");
          } else {
            pages.push('<div class="pf-page pf-page--break">' + innerHtml + "</div>");
          }
        }

        function flushHtmlToParts() {
          if (!pages.length) return;
          parts.push({ type: "html", pagesHtml: '<div class="pf-doc">' + pages.join("") + "</div>" });
          pages = [];
        }

        if (portfolioPartChecked(els.pfIncObservations)) {
          addSectionPage(buildPortfolioObservationsSectionHtml(classId, studentId));
        }

        if (portfolioPartChecked(els.pfIncPerformance)) {
          addSectionPage(buildPortfolioPerformanceSectionHtml(classId, studentId));
          flushHtmlToParts();
          perfPdfParts.forEach(function (p) {
            parts.push(p);
          });
        }

        if (portfolioPartChecked(els.pfIncActivity)) {
          addSectionPage(buildPortfolioActivitySectionHtml(classId, studentId));
          flushHtmlToParts();
          activityPdfParts.forEach(function (p) {
            parts.push(p);
          });
        }

        if (portfolioPartChecked(els.pfIncReview)) {
          addSectionPage(buildPortfolioReviewSectionHtml(classId, studentId));
        }

        flushHtmlToParts();
        return parts;
      });
    });
  }

  function getPortfolioExportCss() {
    return (
      "body{margin:0;padding:0;background:#fff;color:#1c1c1e;font-family:Pretendard,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:15px;line-height:1.62;}" +
      ".pf-doc{max-width:100%;margin:0;}" +
      ".pf-page{box-sizing:border-box;}" +
      ".pf-page--break{page-break-before:always;padding-top:0;margin-top:0;border:0;}" +
      ".pf-doc-title{margin:0 0 6px;font-size:1.35rem;font-weight:800;letter-spacing:-0.02em;page-break-after:avoid;break-after:avoid-page;}" +
      ".pf-meta{margin:0 0 14px;font-size:0.88rem;color:#6a6a72;page-break-after:avoid;break-after:avoid-page;}" +
      ".pf-sec{margin-top:12px;}" +
      ".pf-page--cover .pf-sec--profile{margin-top:0;}" +
      ".pf-page--cover .pf-sec--profile + .pf-sec{margin-top:14px;}" +
      ".pf-profile-grid{margin:4px 0 0;font-size:0.93rem;line-height:1.5;}" +
      ".pf-profile-row{display:grid;grid-template-columns:6.75rem 1fr;column-gap:16px;margin-bottom:8px;page-break-inside:avoid;break-inside:avoid-page;}" +
      ".pf-profile-row__label{margin:0;color:#6a6a72;font-weight:700;}" +
      ".pf-profile-row__value{margin:0;word-break:break-word;color:#1c1c1e;}" +
      ".pf-sec-title{margin:0 0 8px;font-size:1rem;font-weight:800;padding-bottom:4px;border-bottom:1px solid rgba(60,60,67,0.18);page-break-after:avoid;break-after:avoid-page;}" +
      ".pf-block{margin:8px 0;}" +
      ".pf-line{margin:0;padding:1px 0;white-space:pre-wrap;word-break:break-word;line-height:1.62;page-break-inside:avoid;break-inside:avoid-page;}" +
      ".pf-line--head{font-weight:700;}" +
      ".pf-line--label{font-weight:700;color:#3d3d45;margin-top:4px;}" +
      ".pf-sec--eval .pf-eval-area{margin-top:14px;padding-top:12px;border-top:1px solid rgba(60,60,67,0.1);}" +
      ".pf-sec--eval>.pf-sec-title+.pf-eval-area{margin-top:0;padding-top:0;border-top:0;}" +
      ".pf-eval-area-title{font-weight:800;font-size:1.02rem;margin:0 0 10px;page-break-after:avoid;break-after:avoid-page;}" +
      ".pf-eval-q{margin:0 0 12px;}" +
      ".pf-eval-qhead{font-weight:700;font-size:0.84rem;margin:0 0 4px;color:#3d3d45;page-break-after:avoid;break-after:avoid-page;}" +
      ".pf-eval-qtext{margin:0 0 6px;font-size:0.88rem;line-height:1.55;color:#1c1c1e;}" +
      ".pf-eval-score{margin:0;font-size:0.9rem;font-weight:700;page-break-before:avoid;break-before:avoid-page;}" +
      ".pf-eval-area-note-label{font-weight:700;font-size:0.85rem;margin:10px 0 4px;page-break-after:avoid;break-after:avoid-page;}" +
      ".pf-eval-area-note{margin:0;padding:10px 12px;background:rgba(60,60,67,0.06);border-radius:8px;font-size:0.88rem;line-height:1.55;}" +
      ".pf-eval-overall{margin-top:16px;padding:12px 14px;border:1px solid rgba(60,60,67,0.15);border-radius:10px;}" +
      ".pf-eval-overall-title{font-weight:800;margin:0 0 6px;font-size:1rem;page-break-after:avoid;break-after:avoid-page;}" +
      ".pf-eval-overall-body{margin:0;font-size:0.92rem;line-height:1.55;}" +
      ".pf-export-root{box-sizing:border-box;margin:0;padding:0;background:#fff;color:#1c1c1e;font-family:Pretendard,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:15px;line-height:1.62;}"
    );
  }

  function portfolioPdfBaseName(classId, sid) {
    var s = studentById(classId, sid);
    if (!s) return sanitizePortfolioFilePart(sid);
    var code = studentIdCode(s, classId);
    var name = String(s.name || "").trim() || "이름없음";
    return sanitizePortfolioFilePart(code + "_" + name);
  }

  function removePortfolioPdfHost(host) {
    try {
      if (host && host.parentNode) host.parentNode.removeChild(host);
    } catch (eRm) {}
  }

  function lockPortfolioExportUi() {
    if (portfolioExportLockDepth === 0) {
      document.documentElement.classList.add("cm-portfolio-exporting");
    }
    portfolioExportLockDepth += 1;
  }

  function unlockPortfolioExportUi() {
    portfolioExportLockDepth = Math.max(0, portfolioExportLockDepth - 1);
    if (portfolioExportLockDepth === 0) {
      document.documentElement.classList.remove("cm-portfolio-exporting");
    }
  }

  function portfolioHtml2PdfOptions(filename) {
    return {
      margin: [6, 8, 8, 8],
      filename: filename,
      image: { type: "jpeg", quality: 0.92 },
      html2canvas: { scale: 2, useCORS: true, letterRendering: true, scrollY: 0 },
      jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
      pagebreak: {
        mode: ["avoid-all", "css", "legacy"],
        before: ".pf-page--break",
        avoid: [
          ".pf-line",
          ".pf-profile-row",
          ".pf-eval-qhead",
          ".pf-eval-score",
          ".pf-sec-title",
          ".pf-doc-title",
          ".pf-meta",
          ".pf-eval-area-title",
          ".pf-eval-area-note-label",
          ".pf-eval-overall-title",
          "tr",
          "img",
        ],
      },
    };
  }

  function portfolioHtmlToBlob(docHtml) {
    var host = document.createElement("div");
    host.setAttribute("data-cm-portfolio-pdf-host", "1");
    host.style.cssText =
      "position:fixed;left:-12000px;top:0;width:210mm;max-width:210mm;box-sizing:border-box;overflow:visible;background:#fff;";
    host.innerHTML =
      "<style>" + getPortfolioExportCss() + '</style><div class="pf-export-root">' + docHtml + "</div>";
    document.body.appendChild(host);
    var root = host.querySelector(".pf-export-root") || host;
    return html2pdf()
      .set(portfolioHtml2PdfOptions("part.pdf"))
      .from(root)
      .outputPdf("blob")
      .then(function (blob) {
        removePortfolioPdfHost(host);
        return blob;
      })
      .catch(function (err) {
        removePortfolioPdfHost(host);
        throw err;
      });
  }

  function copyAllPdfPagesInto(targetDoc, sourceDoc) {
    var count = sourceDoc.getPageCount();
    if (count < 1) return Promise.resolve();
    var indices = [];
    for (var i = 0; i < count; i++) indices.push(i);
    return targetDoc.copyPages(sourceDoc, indices).then(function (pages) {
      pages.forEach(function (page) {
        targetDoc.addPage(page);
      });
    });
  }

  function buildScanPdfBlob(bytes, indices) {
    if (typeof PDFLib === "undefined" || !indices.length) return Promise.resolve(null);
    var data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return PDFLib.PDFDocument.create().then(function (doc) {
      return PDFLib.PDFDocument.load(data).then(function (src) {
        var pageCount = src.getPageCount();
        var valid = indices.filter(function (i) {
          return i >= 0 && i < pageCount;
        });
        if (!valid.length) return null;
        return doc.copyPages(src, valid).then(function (pages) {
          pages.forEach(function (page) {
            doc.addPage(page);
          });
          return doc.save().then(function (outBytes) {
            return new Blob([outBytes], { type: "application/pdf" });
          });
        });
      });
    });
  }

  function mergePortfolioOrderedParts(parts) {
    if (typeof PDFLib === "undefined") {
      return Promise.reject(new Error("PDFLib missing"));
    }
    if (!parts.length) {
      return Promise.reject(new Error("empty portfolio"));
    }
    var chain = Promise.resolve(PDFLib.PDFDocument.create());
    var htmlBatch = [];

    function flushHtmlBatch(merged) {
      if (!htmlBatch.length) return Promise.resolve(merged);
      var batch = htmlBatch.slice();
      htmlBatch = [];
      var combinedHtml = batch.length === 1 ? batch[0] : mergePortfolioHtmlDocs(batch);
      return portfolioHtmlToBlob(combinedHtml).then(function (blob) {
        return blob.arrayBuffer().then(function (buf) {
          return PDFLib.PDFDocument.load(buf).then(function (slice) {
            return copyAllPdfPagesInto(merged, slice).then(function () {
              return merged;
            });
          });
        });
      });
    }

    parts.forEach(function (part) {
      chain = chain.then(function (merged) {
        if (part.type === "html") {
          htmlBatch.push(part.pagesHtml);
          return merged;
        }
        return flushHtmlBatch(merged).then(function (m) {
          if (part.type === "pdfpages") {
            return buildScanPdfBlob(part.bytes, part.indices).then(function (scanBlob) {
              if (!scanBlob) return m;
              return scanBlob.arrayBuffer().then(function (buf) {
                return PDFLib.PDFDocument.load(buf).then(function (doc) {
                  return copyAllPdfPagesInto(m, doc).then(function () {
                    return m;
                  });
                });
              });
            });
          }
          return m;
        });
      });
    });
    return chain
      .then(function (merged) {
        return flushHtmlBatch(merged);
      })
      .then(function (merged) {
        return merged.save().then(function (bytes) {
          return new Blob([bytes], { type: "application/pdf" });
        });
      });
  }

  function portfolioPdfBlobForStudent(classId, studentId) {
    if (typeof html2pdf === "undefined") {
      return Promise.reject(new Error("html2pdf missing"));
    }
    if (typeof PDFLib === "undefined") {
      return Promise.reject(new Error("PDFLib missing"));
    }
    return buildPortfolioOrderedParts(classId, studentId).then(function (parts) {
      if (!parts.length) {
        return Promise.reject(new Error("no portfolio parts"));
      }
      return mergePortfolioOrderedParts(parts);
    });
  }

  function markPortfolioGenerated(classId, studentId) {
    var data = classDataFor(classId);
    if (!data.portfolioGenerated) data.portfolioGenerated = {};
    data.portfolioGenerated[studentId] = { at: new Date().toISOString() };
    persist();
  }

  function getCheckedPortfolioStudentIds(classId) {
    var scope = els.pfStudentRowsHost;
    if (!scope) return [];
    var want = {};
    scope.querySelectorAll(".pf-student-cb:checked").forEach(function (cb) {
      want[cb.value] = true;
    });
    return studentsSorted(classId)
      .filter(function (s) {
        return want[s.id];
      })
      .map(function (s) {
        return s.id;
      });
  }

  function renderPortfolioStudentCheckboxes(classId) {
    var rowsHost = els.pfStudentRowsHost;
    if (!rowsHost) return;
    rowsHost.innerHTML = "";
    if (!classId) {
      rowsHost.innerHTML = '<p class="cm-empty-hint">클래스를 선택하세요.</p>';
      syncPfSelectAllMasterCheckbox();
      return;
    }
    var list = studentsSorted(classId);
    if (!list.length) {
      rowsHost.innerHTML = '<p class="cm-empty-hint">등록된 학생이 없습니다.</p>';
      syncPfSelectAllMasterCheckbox();
      return;
    }
    list.forEach(function (s) {
      var row = document.createElement("label");
      row.className = "cm-pf-student-row";
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "pf-student-cb";
      cb.value = s.id;
      var span = document.createElement("span");
      span.className = "cm-pf-student-row__text";
      span.textContent = studentListDisplayLabel(s, classId);
      row.appendChild(cb);
      row.appendChild(span);
      rowsHost.appendChild(row);
    });
    syncPfSelectAllMasterCheckbox();
  }

  function renderPortfolioInputStatusCard(classId) {
    var host = els.pfInputStatusHost;
    if (!host) return;
    host.innerHTML = "";
    if (!classId) {
      host.innerHTML = '<p class="cm-empty-hint">클래스를 선택하세요.</p>';
      return;
    }
    var list = studentsSorted(classId);
    if (!list.length) {
      host.innerHTML = '<p class="cm-empty-hint">등록된 학생이 없습니다.</p>';
      return;
    }
    var onlyIncomplete = els.pfStatusFilterIncomplete && els.pfStatusFilterIncomplete.checked;
    var rows = list.map(function (s) {
      var zones = pfReadinessZones(classId, s.id);
      return { s: s, zones: zones, pct: pfReadinessPct(zones) };
    });
    if (onlyIncomplete) {
      rows = rows.filter(function (r) {
        return r.pct < 100;
      });
    }
    if (!rows.length) {
      host.innerHTML = '<p class="cm-empty-hint">조건에 맞는 학생이 없습니다.</p>';
      return;
    }
    rows.forEach(function (r) {
      var cell = document.createElement("div");
      cell.className = "cm-pf-input-status-cell";
      cell.setAttribute("role", "listitem");
      var title = document.createElement("div");
      title.className = "cm-pf-input-status-cell__title";
      title.textContent = studentListDisplayLabel(r.s, classId);
      var barRow = document.createElement("div");
      barRow.className = "cm-pf-input-status-cell__bar-row";
      var track = document.createElement("div");
      track.className = "cm-pf-progress-track";
      track.setAttribute("role", "progressbar");
      track.setAttribute("aria-valuemin", "0");
      track.setAttribute("aria-valuemax", "100");
      track.setAttribute("aria-valuenow", String(r.pct));
      var fill = document.createElement("div");
      fill.className = "cm-pf-progress-fill" + (r.pct >= 100 ? " is-complete" : "");
      fill.style.width = r.pct + "%";
      track.appendChild(fill);
      var pctEl = document.createElement("span");
      pctEl.className = "cm-pf-progress-pct" + (r.pct >= 100 ? " is-done" : "");
      pctEl.textContent = r.pct + "%";
      barRow.appendChild(track);
      barRow.appendChild(pctEl);
      cell.appendChild(title);
      cell.appendChild(barRow);
      host.appendChild(cell);
    });
  }

  function syncPfSelectAllMasterCheckbox() {
    var master = els.pfSelectAllCb;
    if (!master) return;
    var boxes = els.pfStudentRowsHost ? els.pfStudentRowsHost.querySelectorAll(".pf-student-cb") : [];
    if (!boxes.length) {
      master.disabled = true;
      master.checked = false;
      master.indeterminate = false;
      return;
    }
    master.disabled = false;
    var checked = 0;
    for (var i = 0; i < boxes.length; i++) {
      if (boxes[i].checked) checked++;
    }
    master.indeterminate = checked > 0 && checked < boxes.length;
    master.checked = checked === boxes.length;
  }

  function onPfSelectAllMasterChange() {
    var master = els.pfSelectAllCb;
    if (!master || master.disabled || !els.pfStudentRowsHost) return;
    var on = master.checked;
    els.pfStudentRowsHost.querySelectorAll(".pf-student-cb").forEach(function (cb) {
      cb.checked = on;
    });
    master.indeterminate = false;
  }

  function portfolioGenerateButton() {
    return els.btnPortfolioPdf;
  }

  function setPortfolioGenerateProgress(pct) {
    portfolioProgressPending = Math.max(0, Math.min(100, Number(pct) || 0));
    if (portfolioProgressRaf != null) return;
    portfolioProgressRaf = requestAnimationFrame(function () {
      portfolioProgressRaf = null;
      var btn = portfolioGenerateButton();
      if (!btn) return;
      btn.style.setProperty("--cm-pf-progress-num", String(portfolioProgressPending));
    });
  }

  function setPortfolioGenerateBusy(isBusy, initialPct) {
    var btn = portfolioGenerateButton();
    if (!btn) return;
    var lab = btn.querySelector(".cm-pf-gen-label");
    if (isBusy) {
      lockPortfolioExportUi();
      btn.disabled = true;
      btn.classList.add("is-busy");
      btn.setAttribute("aria-busy", "true");
      if (lab) lab.textContent = "생성 중…";
      setPortfolioGenerateProgress(typeof initialPct === "number" ? initialPct : 0);
    } else {
      unlockPortfolioExportUi();
      btn.disabled = false;
      btn.classList.remove("is-busy");
      btn.removeAttribute("aria-busy");
      if (lab) lab.textContent = "포트폴리오 생성하기";
      setPortfolioGenerateProgress(0);
    }
  }

  function clearPortfolioFakeProgress() {
    if (portfolioFakeProgressTimer != null) {
      clearInterval(portfolioFakeProgressTimer);
      portfolioFakeProgressTimer = null;
    }
  }

  function startPortfolioFakeProgress(maxCap) {
    clearPortfolioFakeProgress();
    var cap = typeof maxCap === "number" ? maxCap : 88;
    portfolioFakeProgressTimer = setInterval(function () {
      var btn = portfolioGenerateButton();
      if (!btn || !btn.classList.contains("is-busy")) {
        clearPortfolioFakeProgress();
        return;
      }
      var raw = (btn.style.getPropertyValue("--cm-pf-progress") || "0%").replace("%", "");
      var cur = parseFloat(raw);
      if (isNaN(cur)) cur = 0;
      if (cur >= cap) return;
      setPortfolioGenerateProgress(Math.min(cur + 1.2, cap));
    }, 380);
  }

  function finishPortfolioGenerateUiSoon() {
    clearPortfolioFakeProgress();
    setPortfolioGenerateProgress(100);
    setTimeout(function () {
      setPortfolioGenerateBusy(false);
    }, 420);
  }

  function exportPortfoliosPdf() {
    var classId = ui.portfolioClassId;
    if (!classId) {
      toast("클래스를 선택하세요.");
      return;
    }
    var ids = getCheckedPortfolioStudentIds(classId);
    if (!ids.length) {
      toast("포트폴리오를 받을 학생을 한 명 이상 선택하세요.");
      return;
    }
    if (typeof html2pdf === "undefined" || typeof PDFLib === "undefined") {
      toast("PDF 변환 도구를 불러오지 못했습니다. 인터넷 연결 후 새로고침해 주세요.");
      return;
    }
    if (ids.length === 1) {
      setPortfolioGenerateBusy(true, 0);
      startPortfolioFakeProgress(88);
      portfolioPdfBlobForStudent(classId, ids[0]).then(
        function (blob) {
          clearPortfolioFakeProgress();
          downloadBlobAsFile(blob, portfolioPdfBaseName(classId, ids[0]) + ".pdf");
          markPortfolioGenerated(classId, ids[0]);
          toast("PDF 파일을 다운로드했습니다.");
          finishPortfolioGenerateUiSoon();
        },
        function (err) {
          clearPortfolioFakeProgress();
          setPortfolioGenerateBusy(false);
          console.error("portfolio pdf", err);
          toast("PDF 생성에 실패했습니다. 잠시 후 다시 시도해 주세요.");
        }
      );
      return;
    }
    if (typeof JSZip === "undefined") {
      toast("ZIP 라이브러리를 불러오지 못했습니다. 인터넷 연결 후 새로고침해 주세요.");
      return;
    }
    var n = ids.length;
    setPortfolioGenerateBusy(true, 0);
    toast("선택한 학생 PDF를 순서대로 생성합니다…");
    var zip = new JSZip();
    var idx = 0;
    function step() {
      if (idx >= ids.length) {
        setPortfolioGenerateProgress((n / (n + 1)) * 100);
        zip
          .generateAsync({ type: "blob" })
          .then(function (blob) {
            downloadBlobAsFile(blob, "포트폴리오_선택" + ids.length + "명_pdf.zip");
            ids.forEach(function (sid) {
              markPortfolioGenerated(classId, sid);
            });
            toast("ZIP(PDF) 파일을 다운로드했습니다.");
            finishPortfolioGenerateUiSoon();
          })
          .catch(function () {
            toast("ZIP 생성 중 오류가 났습니다.");
            setPortfolioGenerateBusy(false);
          });
        return;
      }
      setPortfolioGenerateProgress((idx / (n + 1)) * 100);
      var sid = ids[idx];
      portfolioPdfBlobForStudent(classId, sid).then(
        function (blob) {
          zip.file(portfolioPdfBaseName(classId, sid) + ".pdf", blob);
          idx++;
          setPortfolioGenerateProgress((idx / (n + 1)) * 100);
          requestAnimationFrame(step);
        },
        function (err) {
          console.error("portfolio pdf zip", err);
          toast("PDF 생성에 실패했습니다. (" + (idx + 1) + "번째 학생부터 중단)");
          setPortfolioGenerateBusy(false);
        }
      );
    }
    step();
  }

  function openPortfolioAiPromptModal() {
    if (els.portfolioAiPromptText) els.portfolioAiPromptText.textContent = PORTFOLIO_AI_PROMPT;
    openModal("portfolioAiPromptModal");
  }

  function renderPortfolio() {
    fillClassSelect(els.portfolioClassSelect, ui.portfolioClassId);
    ui.portfolioClassId = els.portfolioClassSelect ? els.portfolioClassSelect.value : null;
    renderPortfolioStudentCheckboxes(ui.portfolioClassId);
    renderPortfolioInputStatusCard(ui.portfolioClassId);
  }

  function renderAll() {
    syncUiClassIds();
    renderOffice();
    renderHome();
    renderClasses();
    renderPerformance();
    renderActivity();
    renderStudentIndividual();
    renderPortfolio();
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function escapeAttr(str) {
    return escapeHtml(str).replace(/'/g, "&#39;");
  }

  function formatDateKo(d) {
    return d.getFullYear() + "." + String(d.getMonth() + 1).padStart(2, "0") + "." + String(d.getDate()).padStart(2, "0");
  }

  function copyTextFallback(text) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      toast("복사했습니다.");
    } catch (e) {
      toast("복사하지 못했습니다. 텍스트를 직접 선택해 복사해 주세요.");
    }
    document.body.removeChild(ta);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(
        function () {
          toast("복사했습니다.");
        },
        function () {
          copyTextFallback(text);
        }
      );
    }
    copyTextFallback(text);
  }

  function downloadText(filename, text) {
    var a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    a.download = filename;
    a.click();
    toast("내려받았습니다.");
  }

  function pdfZipEntryName(fileRef) {
    return "pdfs/" + String(fileRef).replace(/[^a-zA-Z0-9._-]/g, "_") + ".pdf";
  }

  function collectPdfRefsFromState(st) {
    var refs = [];
    var seen = {};
    function push(ref) {
      if (!ref || seen[ref]) return;
      seen[ref] = true;
      refs.push(ref);
    }
    (st.classes || []).forEach(function (c) {
      var data = st.classData && st.classData[c.id];
      if (!data) return;
      Object.keys(data.perfUploads || {}).forEach(function (k) {
        push(data.perfUploads[k] && data.perfUploads[k].fileRef);
      });
      Object.keys(data.activityBulkUploads || {}).forEach(function (k) {
        push(data.activityBulkUploads[k] && data.activityBulkUploads[k].fileRef);
      });
      Object.keys(data.activityRecords || {}).forEach(function (actId) {
        var recs = data.activityRecords[actId] || {};
        Object.keys(recs).forEach(function (sid) {
          push(recs[sid] && recs[sid].fileRef);
        });
      });
      (data.artifacts || []).forEach(function (art) {
        push(art && art.fileRef);
      });
    });
    return refs;
  }

  function resetUiAfterDataRestore() {
    ui.perfSubject = "";
    ui.activitySubject = "";
    ui.perfUploadClassId = ui.activityRecordClassId = ui.reviewClassId = ui.siClassId = ui.portfolioClassId = null;
    ui.perfUploadAssessmentId = null;
    ui.activityRecordActivityId = null;
    ui.studentIndividualOpenId = null;
  }

  function applyRestoredState(parsed) {
    state = normalizeLoadedState(parsed);
    if (!persist()) {
      toast("복원 중 설정 저장에 실패했습니다. 저장 공간·브라우저 설정을 확인해 주세요.");
    }
    resetUiAfterDataRestore();
    return migrateLegacyPdfBlobsToIdb()
      .then(function () {
        renderAll();
      })
      .catch(function () {
        renderAll();
      });
  }

  function exportFullBackupZip() {
    if (typeof JSZip === "undefined") {
      toast("ZIP 라이브러리를 불러오지 못했습니다. 인터넷 연결 후 새로고침해 주세요.");
      return;
    }
    var payload = buildPersistPayload(state);
    var refs = collectPdfRefsFromState(payload);
    toast("전체 백업을 만드는 중… (PDF " + refs.length + "개)");
    var zip = new JSZip();
    zip.file(
      "manifest.json",
      JSON.stringify(
        {
          format: BACKUP_FORMAT,
          version: BACKUP_VERSION,
          exportedAt: new Date().toISOString(),
          app: "클래스매이트",
          pdfRefs: refs.map(function (ref) {
            return { key: ref, entry: pdfZipEntryName(ref) };
          }),
        },
        null,
        2
      )
    );
    zip.file("state.json", JSON.stringify(payload, null, 2));
    var idx = 0;
    function next() {
      if (idx >= refs.length) {
        return zip.generateAsync({ type: "blob", compression: "DEFLATE" }).then(function (blob) {
          downloadBlobAsFile(blob, "classmate_full_backup_" + new Date().toISOString().slice(0, 10) + ".zip");
          toast("전체 백업을 받았습니다. (기록 + PDF " + refs.length + "개)");
        });
      }
      var ref = refs[idx++];
      return idbGetPdfBuffer(ref)
        .then(function (buf) {
          if (buf) {
            zip.file(pdfZipEntryName(ref), pdfBytesFromArrayBuffer(buf));
          }
          return next();
        })
        .catch(function () {
          return next();
        });
    }
    next().catch(function (err) {
      console.error("full backup", err);
      toast("전체 백업 생성에 실패했습니다.");
    });
  }

  function restorePdfsFromBackupZip(zip, parsed) {
    var pdfJobs = [];
    var manifestFile = zip.file("manifest.json");
    function queueEntry(key, entry) {
      var zf = zip.file(entry);
      if (!zf || !key) return;
      pdfJobs.push(
        zf.async("arraybuffer").then(function (buf) {
          return idbPutPdfBuffer(key, buf);
        })
      );
    }
    if (manifestFile) {
      return manifestFile.async("string").then(function (mtext) {
        var manifest = safeParse(mtext, null);
        var list = manifest && Array.isArray(manifest.pdfRefs) ? manifest.pdfRefs : [];
        if (list.length) {
          list.forEach(function (item) {
            queueEntry(item.key, item.entry || pdfZipEntryName(item.key));
          });
        } else {
          collectPdfRefsFromState(parsed).forEach(function (ref) {
            queueEntry(ref, pdfZipEntryName(ref));
          });
        }
        return Promise.all(pdfJobs);
      });
    }
    collectPdfRefsFromState(parsed).forEach(function (ref) {
      queueEntry(ref, pdfZipEntryName(ref));
    });
    return Promise.all(pdfJobs);
  }

  function importFullBackupZip(file) {
    if (typeof JSZip === "undefined") {
      toast("ZIP 라이브러리를 불러오지 못했습니다. 인터넷 연결 후 새로고침해 주세요.");
      return;
    }
    if (!file.arrayBuffer) {
      toast("이 브라우저에서는 ZIP 복원을 지원하지 않습니다.");
      return;
    }
    file
      .arrayBuffer()
      .then(function (ab) {
        return JSZip.loadAsync(ab);
      })
      .then(function (zip) {
        var stateFile = zip.file("state.json");
        if (!stateFile) throw new Error("missing state.json");
        return stateFile.async("string").then(function (text) {
          return { zip: zip, parsed: safeParse(text, null) };
        });
      })
      .then(function (ctx) {
        if (!ctx.parsed || !Array.isArray(ctx.parsed.classes)) throw new Error("invalid state");
        if (!confirm("전체 백업으로 덮어쓸까요? 현재 이 브라우저에 저장된 데이터가 모두 바뀝니다.")) return null;
        return clearAllPdfIdb().then(function () {
          return ctx;
        });
      })
      .then(function (ctx) {
        if (!ctx) return null;
        return restorePdfsFromBackupZip(ctx.zip, ctx.parsed).then(function () {
          return ctx.parsed;
        });
      })
      .then(function (parsed) {
        if (!parsed) return;
        return applyRestoredState(parsed).then(function () {
          toast("전체 백업을 복원했습니다.");
        });
      })
      .catch(function (err) {
        console.error("full restore", err);
        toast("전체 백업 복원에 실패했습니다. 파일이 손상되었는지 확인해 주세요.");
      });
  }

  function importJsonBackup(file) {
    var reader = new FileReader();
    reader.onerror = function () {
      toast("백업 파일을 읽지 못했습니다.");
    };
    reader.onload = function () {
      var parsed = safeParse(String(reader.result || ""), null);
      if (!parsed || !confirm("백업으로 덮어쓸까요?")) return;
      applyRestoredState(parsed).then(function () {
        toast("복원했습니다. (PDF는 전체 백업 ZIP에만 포함됩니다)");
      });
    };
    reader.readAsText(file, "utf-8");
  }

  function renderStorageStatus() {
    var host = els.storageStatusHost;
    if (!host) return;
    var classCount = state.classes.length;
    var studentCount = 0;
    state.classes.forEach(function (c) {
      var data = state.classData[c.id];
      if (data && data.students) studentCount += data.students.length;
    });
    var pdfCount = collectPdfRefsFromState(state).length;
    var storageOk = isLocalStorageAvailable();
    var isHosted = /\.github\.io$/i.test(location.hostname);
    var html =
      '<ul class="cm-storage-status">' +
      "<li><strong>저장 위치</strong> 이 브라우저·이 기기 (localStorage + IndexedDB)</li>" +
      "<li><strong>클래스</strong> " +
      classCount +
      "개 · <strong>학생</strong> " +
      studentCount +
      "명 · <strong>스캔 PDF</strong> " +
      pdfCount +
      "개</li>";
    if (!storageOk) {
      html +=
        '<li class="cm-storage-status__warn">브라우저 저장을 사용할 수 없습니다. 시크릿 모드를 끄거나 Chrome·Edge 일반 창을 사용하세요.</li>';
    }
    if (isHosted) {
      html +=
        '<li class="cm-storage-status__note">웹 링크로 사용 중입니다. 입력·업로드한 내용은 <strong>서버에 올라가지 않으며</strong> 이 컴퓨터·브라우저에만 남습니다.</li>';
    }
    html += "</ul>";
    host.innerHTML = html;
  }

  function bindEvents() {
    els.tabs.forEach(function (btn) {
      btn.addEventListener("click", function () {
        activateTab(btn.getAttribute("data-tab-target"));
      });
    });

    if (els.teacherForm) {
      els.teacherForm.addEventListener("submit", function (e) {
        e.preventDefault();
        state.teacher.school = els.teacherSchool.value.trim();
        state.teacher.name = els.teacherName.value.trim();
        state.teacher.subject = els.teacherSubject ? els.teacherSubject.value : "";
        persist();
        toast("교사 기본 설정을 저장했습니다.");
        renderHome();
      });
    }

    if (els.btnExportFullBackup) {
      els.btnExportFullBackup.addEventListener("click", exportFullBackupZip);
    }

    if (els.btnExportJson) {
      els.btnExportJson.addEventListener("click", function () {
        var json;
        try {
          json = JSON.stringify(buildPersistPayload(state), null, 2);
        } catch (e) {
          toast("백업 파일을 만들지 못했습니다. 데이터가 너무 크면 관리실에서 불필요한 클래스를 정리해 보세요.");
          return;
        }
        var a = document.createElement("a");
        var u = URL.createObjectURL(new Blob([json], { type: "application/json;charset=utf-8" }));
        a.href = u;
        a.download = "classmate_backup_" + new Date().toISOString().slice(0, 10) + ".json";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () {
          URL.revokeObjectURL(u);
        }, 2000);
        toast("가벼운 백업(JSON)을 받았습니다. 스캔 PDF는 포함되지 않습니다.");
      });
    }

    if (els.importBackupFile) {
      els.importBackupFile.addEventListener("change", function () {
        var f = els.importBackupFile.files && els.importBackupFile.files[0];
        els.importBackupFile.value = "";
        if (!f) return;
        var name = String(f.name || "").toLowerCase();
        if (name.endsWith(".zip")) {
          importFullBackupZip(f);
          return;
        }
        if (name.endsWith(".json")) {
          importJsonBackup(f);
          return;
        }
        toast(".zip(전체 백업) 또는 .json(가벼운 백업) 파일을 선택해 주세요.");
      });
    }

    if (els.btnResetAll) {
      els.btnResetAll.addEventListener("click", function () {
        if (!confirm("모든 데이터를 삭제할까요?")) return;
        clearAllPdfIdb().finally(function () {
          try {
            localStorage.removeItem(STORAGE_KEY);
          } catch (e) {}
          state = defaultState();
          ui.perfSubject = "";
          ui.activitySubject = "";
          ui.perfUploadClassId = ui.activityRecordClassId = ui.reviewClassId = ui.siClassId = ui.portfolioClassId = null;
          resetUiAfterDataRestore();
          renderAll();
          toast("삭제했습니다.");
        });
      });
    }

    var homeCalPrev = document.getElementById("homeCalPrev");
    var homeCalNext = document.getElementById("homeCalNext");
    var homeCalToday = document.getElementById("homeCalToday");
    if (homeCalPrev) {
      homeCalPrev.addEventListener("click", function () {
        var dash = ensureDashboard();
        dash.calendarYm = ymAddMonths(dash.calendarYm, -1);
        persist();
        renderHome();
      });
    }
    if (homeCalNext) {
      homeCalNext.addEventListener("click", function () {
        var dash = ensureDashboard();
        dash.calendarYm = ymAddMonths(dash.calendarYm, 1);
        persist();
        renderHome();
      });
    }
    if (homeCalToday) {
      homeCalToday.addEventListener("click", function () {
        var dash = ensureDashboard();
        dash.selectedDate = todayYmd();
        dash.calendarYm = dash.selectedDate.slice(0, 7);
        persist();
        renderHome();
      });
    }

    var homeTodayHost = document.getElementById("homeTodayClassesHost");
    if (homeTodayHost) {
      homeTodayHost.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-home-class]");
        if (!btn) return;
        openClassInManagement(btn.getAttribute("data-home-class"));
      });
    }

    if (els.btnSaveTimetable) {
      els.btnSaveTimetable.addEventListener("click", saveTimetableFromDom);
    }

    if (els.classAddForm) {
      els.classAddForm.addEventListener("submit", function (e) {
        e.preventDefault();
        var subject = els.classSubject.value.trim();
        var room = els.classRoom ? els.classRoom.value.trim() : "";
        var grade = els.classGrade.value.trim();
        var classNum = els.classClassNum.value.trim();
        var area = els.classArea ? els.classArea.value : "";
        if (!subject || !room || !grade || !classNum || !area) {
          toast("과목명, 수업장소, 학년, 반, 영역을 입력하세요.");
          return;
        }
        var id = uid();
        state.classes.push({
          id: id,
          school: "",
          grade: grade,
          classNum: classNum,
          subject: subject,
          room: room,
          area: area,
          semester: "",
          memo: "",
          createdAt: new Date().toISOString(),
        });
        ensureClassBucket(id);
        if (!ui.perfUploadClassId) ui.perfUploadClassId = id;
        if (!ui.activityRecordClassId) ui.activityRecordClassId = id;
        if (!ui.reviewClassId) ui.reviewClassId = id;
        if (!ui.siClassId) ui.siClassId = id;
        if (!ui.portfolioClassId) ui.portfolioClassId = id;
        persist();
        els.classSubject.value = "";
        if (els.classRoom) els.classRoom.value = "";
        els.classGrade.value = "";
        els.classClassNum.value = "";
        if (els.classArea) els.classArea.value = "";
        fillAllRosterClassSelects(id);
        if (els.officeRosterClassSelect) els.officeRosterClassSelect.value = id;
        toast("클래스를 개설했습니다.");
        renderAll();
      });
    }

    if (els.officeRosterExcelImport) {
      els.officeRosterExcelImport.addEventListener("change", function () {
        var f = els.officeRosterExcelImport.files && els.officeRosterExcelImport.files[0];
        if (els.officeRosterFileName) {
          els.officeRosterFileName.textContent = f ? f.name : "선택된 파일 없음";
        }
      });
    }

    if (els.officeRosterForm) {
      els.officeRosterForm.addEventListener("submit", function (e) {
        e.preventDefault();
        var classId = els.officeRosterClassSelect ? els.officeRosterClassSelect.value : "";
        var f = els.officeRosterExcelImport && els.officeRosterExcelImport.files && els.officeRosterExcelImport.files[0];
        if (!classId) {
          toast("명렬을 올릴 클래스를 선택하세요.");
          return;
        }
        if (!f) {
          toast("명렬 파일을 선택하세요.");
          return;
        }
        importRosterToClass(classId, f);
      });
    }

    if (els.classListHost) {
      els.classListHost.addEventListener("click", function (e) {
        if (e.target.closest("[data-class-edit]")) {
          e.stopPropagation();
          var editId = e.target.closest("[data-class-edit]").getAttribute("data-class-edit");
          var c = classById(editId);
          if (!c) return;
          els.editClassId.value = c.id;
          els.editClassSubject.value = c.subject || "";
          if (els.editClassRoom) els.editClassRoom.value = c.room || "";
          els.editClassGrade.value = c.grade || "";
          els.editClassClassNum.value = c.classNum || "";
          if (RT) fillOptionSelect(els.editClassArea, RT.classAreas, c.area || "");
          else if (els.editClassArea) els.editClassArea.value = c.area || "";
          openModal("editClassModal");
          return;
        }
        if (e.target.closest("[data-class-del]")) {
          e.stopPropagation();
          var delId = e.target.closest("[data-class-del]").getAttribute("data-class-del");
          var dc = classById(delId);
          if (!dc || !confirm("「" + classDisplayName(dc) + "」 수업과 모든 데이터를 삭제할까요?")) return;
          state.classes = state.classes.filter(function (c) {
            return c.id !== delId;
          });
          delete state.classData[delId];
          purgeClassFromTimetable(delId);
          if (ui.perfUploadClassId === delId) ui.perfUploadClassId = state.classes[0] ? state.classes[0].id : null;
          if (ui.activityRecordClassId === delId) ui.activityRecordClassId = state.classes[0] ? state.classes[0].id : null;
          if (ui.reviewClassId === delId) ui.reviewClassId = state.classes[0] ? state.classes[0].id : null;
          if (ui.siClassId === delId) ui.siClassId = state.classes[0] ? state.classes[0].id : null;
          if (ui.portfolioClassId === delId) ui.portfolioClassId = state.classes[0] ? state.classes[0].id : null;
          if (ui.studentIndividualOpenId) {
            var still = studentById(ui.siClassId, ui.studentIndividualOpenId);
            if (!still) ui.studentIndividualOpenId = null;
          }
          if (ui.selectedClassDetailId === delId) ui.selectedClassDetailId = null;
          persist();
          renderAll();
          toast("삭제했습니다.");
          return;
        }
        var item = e.target.closest(".cm-mate-class-item[data-class-id]");
        if (item) {
          toggleClassStudentDetail(item.getAttribute("data-class-id"));
        }
      });
      els.classListHost.addEventListener("keydown", function (e) {
        if (e.key !== "Enter" && e.key !== " ") return;
        var item = e.target.closest(".cm-mate-class-item[data-class-id]");
        if (!item || e.target.closest("[data-class-edit]") || e.target.closest("[data-class-del]")) return;
        e.preventDefault();
        toggleClassStudentDetail(item.getAttribute("data-class-id"));
      });
    }

    if (els.addStudentForm) {
      els.addStudentForm.addEventListener("submit", function (e) {
        e.preventDefault();
        var classId = els.addStudentClassId ? els.addStudentClassId.value : "";
        if (!classId) {
          toast("클래스를 선택하세요.");
          return;
        }
        var no = els.addStudentNo ? els.addStudentNo.value : "";
        var name = els.addStudentName ? els.addStudentName.value.trim() : "";
        if (!name) {
          toast("이름을 입력하세요.");
          return;
        }
        addStudentToClass(classId, no, name);
        closeModal("addStudentModal");
        toast("학생을 추가했습니다.");
        if (ui.selectedClassDetailId === classId) {
          renderClassDetailRoster(classId);
          renderClassList();
        } else {
          renderAll();
        }
      });
    }

    if (els.editClassForm) {
      els.editClassForm.addEventListener("submit", function (e) {
        e.preventDefault();
        var c = classById(els.editClassId.value);
        if (!c) return;
        c.school = "";
        c.subject = els.editClassSubject.value.trim();
        c.room = els.editClassRoom ? els.editClassRoom.value.trim() : "";
        c.grade = els.editClassGrade.value.trim();
        c.classNum = els.editClassClassNum.value.trim();
        c.area = els.editClassArea ? els.editClassArea.value : "";
        if (!c.subject || !c.room || !c.grade || !c.classNum || !c.area) {
          toast("과목명, 수업장소, 학년, 반, 영역을 입력하세요.");
          return;
        }
        persist();
        closeModal("editClassModal");
        renderAll();
        toast("수정했습니다.");
      });
    }

    document.querySelectorAll("[data-close-modal]").forEach(function (el) {
      el.addEventListener("click", function () {
        var target = el.getAttribute("data-close-modal");
        if (target === "editClass") closeModal("editClassModal");
        if (target === "addStudent") closeModal("addStudentModal");
        if (target === "perfPreview") closeModal("perfPdfPreviewModal");
        if (target === "activityPreview") closeActivityPdfPreview();
        if (target === "pfprompt") closeModal("portfolioAiPromptModal");
        if (target === "perfAssessmentDetail") closeModal("perfAssessmentDetailModal");
        if (target === "activityDetail") closeModal("activityDetailModal");
      });
    });

    if (els.perfSubjectSelect) {
      els.perfSubjectSelect.addEventListener("change", function () {
        ui.perfSubject = els.perfSubjectSelect.value;
        ui.perfUploadAssessmentId = null;
        renderPerformance();
      });
    }

    if (els.perfAssessmentAddForm) {
      els.perfAssessmentAddForm.addEventListener("submit", function (e) {
        e.preventDefault();
        var subject = ui.perfSubject;
        if (!subject) {
          toast("과목을 선택하세요.");
          return;
        }
        var title = els.perfAssessmentTitle.value.trim();
        var maxScore = parseInt(els.perfAssessmentMaxScore.value, 10);
        var description = els.perfAssessmentDescription.value.trim();
        if (!title) {
          toast("수행평가 명칭을 입력하세요.");
          return;
        }
        if (isNaN(maxScore) || maxScore < 1) {
          toast("총점을 입력하세요.");
          return;
        }
        if (!description) {
          toast("설명을 입력하세요.");
          return;
        }
        var sp = ensureSubjectPerf(subject);
        sp.assessments.push({
          id: uid(),
          title: title,
          maxScore: maxScore,
          description: description,
          createdAt: new Date().toISOString(),
        });
        els.perfAssessmentTitle.value = "";
        els.perfAssessmentMaxScore.value = "";
        els.perfAssessmentDescription.value = "";
        persist();
        toast("수행평가를 개설했습니다.");
        renderPerformance();
      });
    }

    if (els.perfAssessmentListHost) {
      els.perfAssessmentListHost.addEventListener("click", function (e) {
        var openBtn = e.target.closest("[data-perf-assessment-open]");
        if (!openBtn) return;
        openPerfAssessmentDetailModal(openBtn.getAttribute("data-perf-assessment-open"));
      });
    }

    if (els.perfAssessmentDetailForm) {
      els.perfAssessmentDetailForm.addEventListener("submit", function (e) {
        e.preventDefault();
        savePerfAssessmentDetail();
      });
    }

    if (els.perfAssessmentDetailDeleteBtn) {
      els.perfAssessmentDetailDeleteBtn.addEventListener("click", deletePerfAssessmentDetail);
    }

    if (els.perfUploadClassSelect) {
      els.perfUploadClassSelect.addEventListener("change", function () {
        ui.perfUploadClassId = els.perfUploadClassSelect.value || null;
        renderPerfPageAssign();
      });
    }

    if (els.perfUploadAssessmentSelect) {
      els.perfUploadAssessmentSelect.addEventListener("change", function () {
        ui.perfUploadAssessmentId = els.perfUploadAssessmentSelect.value || null;
        if (els.perfBulkPdfInput) els.perfBulkPdfInput.value = "";
        renderPerfPageAssign();
      });
    }

    if (els.perfBulkPdfInput) {
      els.perfBulkPdfInput.addEventListener("change", function () {
        var f = els.perfBulkPdfInput.files && els.perfBulkPdfInput.files[0];
        els.perfBulkPdfInput.value = "";
        handlePerfBulkPdfUpload(f);
      });
    }

    if (els.perfSaveSegmentsBtn) {
      els.perfSaveSegmentsBtn.addEventListener("click", savePerfSegments);
    }

    if (els.perfClearPdfBtn) {
      els.perfClearPdfBtn.addEventListener("click", clearPerfPdf);
    }

    if (els.perfUploadCard) {
      els.perfUploadCard.addEventListener("click", function (e) {
        if (e.target.closest("[data-perf-equal-split]")) {
          applyEqualPageSplit();
          return;
        }
        var previewBtn = e.target.closest("[data-perf-preview]");
        if (previewBtn) {
          openPerfStudentPreview(previewBtn.getAttribute("data-perf-preview"));
        }
      });
    }

    if (els.activitySubjectSelect) {
      els.activitySubjectSelect.addEventListener("change", function () {
        ui.activitySubject = els.activitySubjectSelect.value;
        ui.activityRecordActivityId = null;
        renderActivity();
      });
    }

    if (els.activityAddForm) {
      els.activityAddForm.addEventListener("submit", function (e) {
        e.preventDefault();
        var subject = ui.activitySubject;
        if (!subject) {
          toast("과목을 선택하세요.");
          return;
        }
        var title = els.activityTitle.value.trim();
        var description = els.activityDescription.value.trim();
        if (!title) {
          toast("활동 명칭을 입력하세요.");
          return;
        }
        if (!description) {
          toast("설명을 입력하세요.");
          return;
        }
        var sa = ensureSubjectActivity(subject);
        sa.activities.push({
          id: uid(),
          title: title,
          description: description,
          createdAt: new Date().toISOString(),
        });
        els.activityTitle.value = "";
        els.activityDescription.value = "";
        persist();
        toast("수업활동을 개설했습니다.");
        renderActivity();
      });
    }

    if (els.activityListHost) {
      els.activityListHost.addEventListener("click", function (e) {
        var openBtn = e.target.closest("[data-activity-open]");
        if (!openBtn) return;
        openActivityDetailModal(openBtn.getAttribute("data-activity-open"));
      });
    }

    if (els.activityDetailForm) {
      els.activityDetailForm.addEventListener("submit", function (e) {
        e.preventDefault();
        saveActivityDetail();
      });
    }

    if (els.activityDetailDeleteBtn) {
      els.activityDetailDeleteBtn.addEventListener("click", deleteActivityDetail);
    }

    if (els.activityRecordClassSelect) {
      els.activityRecordClassSelect.addEventListener("change", function () {
        ui.activityRecordClassId = els.activityRecordClassSelect.value || null;
        renderActivityBulkPageAssign();
        renderActivityStudentRecords();
      });
    }

    if (els.activityRecordActivitySelect) {
      els.activityRecordActivitySelect.addEventListener("change", function () {
        ui.activityRecordActivityId = els.activityRecordActivitySelect.value || null;
        if (els.activityBulkPdfInput) els.activityBulkPdfInput.value = "";
        renderActivityBulkPageAssign();
        renderActivityStudentRecords();
      });
    }

    if (els.activityBulkCard) {
      els.activityBulkCard.addEventListener("click", function (e) {
        if (e.target.closest("[data-activity-equal-split]")) {
          applyEqualActivityPageSplit();
          return;
        }
        var bulkPreview = e.target.closest("[data-activity-bulk-preview]");
        if (bulkPreview && !bulkPreview.disabled) {
          openActivityBulkStudentPreview(bulkPreview.getAttribute("data-activity-bulk-preview"));
        }
      });
    }

    if (els.activityBulkPdfInput) {
      els.activityBulkPdfInput.addEventListener("change", function () {
        var f = els.activityBulkPdfInput.files && els.activityBulkPdfInput.files[0];
        els.activityBulkPdfInput.value = "";
        handleActivityBulkPdfUpload(f);
      });
    }

    if (els.activitySaveSegmentsBtn) {
      els.activitySaveSegmentsBtn.addEventListener("click", saveActivityBulkSegments);
    }

    if (els.activityClearBulkPdfBtn) {
      els.activityClearBulkPdfBtn.addEventListener("click", clearActivityBulkPdf);
    }

    if (els.activityRecordCard) {
      els.activityRecordCard.addEventListener("click", function (e) {
        var bulkPreview = e.target.closest("[data-activity-bulk-preview]");
        if (bulkPreview) {
          openActivityBulkStudentPreview(bulkPreview.getAttribute("data-activity-bulk-preview"));
          return;
        }
        var previewBtn = e.target.closest("[data-activity-preview]");
        if (previewBtn) {
          openActivityStudentPdfPreview(previewBtn.getAttribute("data-activity-preview"));
          return;
        }
        var clearBtn = e.target.closest("[data-activity-pdf-clear]");
        if (clearBtn) {
          var classId = ui.activityRecordClassId;
          var activityId = ui.activityRecordActivityId;
          var sid = clearBtn.getAttribute("data-activity-pdf-clear");
          if (!classId || !activityId || !sid) return;
          if (!confirm("이 학생의 PDF를 삭제할까요?")) return;
          var dataClr = classDataFor(classId);
          var recClr = getActivityRecord(dataClr, activityId, sid);
          var refClr = recClr && recClr.fileRef;
          function finishClearStudentPdf() {
            saveActivityRecord(classId, activityId, sid, { fileName: "", fileMime: "", fileRef: "", fileData: "" });
            toast("PDF를 삭제했습니다.");
            renderActivityStudentRecords();
          }
          if (refClr) {
            idbDeletePdfKey(refClr).then(finishClearStudentPdf).catch(finishClearStudentPdf);
          } else {
            finishClearStudentPdf();
          }
        }
      });

      els.activityRecordCard.addEventListener("change", function (e) {
        if (e.target.hasAttribute("data-activity-pdf")) {
          handleActivityStudentPdfUpload(e.target);
        }
      });

      els.activityRecordCard.addEventListener(
        "blur",
        function (e) {
          var notesEl = e.target.closest("[data-activity-notes]");
          if (!notesEl) return;
          var classId = ui.activityRecordClassId;
          var activityId = ui.activityRecordActivityId;
          var sid = notesEl.getAttribute("data-student-id");
          if (!classId || !activityId || !sid) return;
          saveActivityRecord(classId, activityId, sid, { notes: notesEl.value.trim() });
        },
        true
      );
    }

    if (els.portfolioClassSelect) {
      els.portfolioClassSelect.addEventListener("change", function () {
        ui.portfolioClassId = els.portfolioClassSelect.value || null;
        renderPortfolio();
      });
    }

    if (els.pfStatusFilterIncomplete) {
      els.pfStatusFilterIncomplete.addEventListener("change", function () {
        renderPortfolioInputStatusCard(ui.portfolioClassId);
      });
    }

    if (els.pfSelectAllCb) {
      els.pfSelectAllCb.addEventListener("change", onPfSelectAllMasterChange);
    }

    if (els.pfStudentRowsHost) {
      els.pfStudentRowsHost.addEventListener("change", function (e) {
        if (e.target.classList && e.target.classList.contains("pf-student-cb")) {
          syncPfSelectAllMasterCheckbox();
        }
      });
    }

    if (els.btnPortfolioPdf) {
      els.btnPortfolioPdf.addEventListener("click", exportPortfoliosPdf);
    }

    if (els.btnPortfolioAiPromptView) {
      els.btnPortfolioAiPromptView.addEventListener("click", openPortfolioAiPromptModal);
    }

    if (els.btnCopyPortfolioAiPrompt) {
      els.btnCopyPortfolioAiPrompt.addEventListener("click", function () {
        if (els.portfolioAiPromptText) copyText(els.portfolioAiPromptText.textContent);
      });
    }
  }

  function cacheElements() {
    els.tabs = document.querySelectorAll(".tab[data-tab-target]");
    els.panels = document.querySelectorAll(".tab-panel[data-tab-panel]");
    els.toast = document.getElementById("cmToast");
    els.teacherForm = document.getElementById("teacherForm");
    els.teacherSchool = document.getElementById("teacherSchool");
    els.teacherName = document.getElementById("teacherName");
    els.teacherSubject = document.getElementById("teacherSubject");
    els.btnExportFullBackup = document.getElementById("btnExportFullBackup");
    els.btnExportJson = document.getElementById("btnExportJson");
    els.importBackupFile = document.getElementById("importBackupFile");
    els.storageStatusHost = document.getElementById("storageStatusHost");
    els.btnResetAll = document.getElementById("btnResetAll");
    els.classAddForm = document.getElementById("classAddForm");
    els.classSubject = document.getElementById("classSubject");
    els.classRoom = document.getElementById("classRoom");
    els.classGrade = document.getElementById("classGrade");
    els.classClassNum = document.getElementById("classClassNum");
    els.classArea = document.getElementById("classArea");
    els.officeRosterForm = document.getElementById("officeRosterForm");
    els.officeRosterClassSelect = document.getElementById("officeRosterClassSelect");
    els.officeRosterExcelImport = document.getElementById("officeRosterExcelImport");
    els.officeRosterFileName = document.getElementById("officeRosterFileName");
    els.classListHost = document.getElementById("classListHost");
    els.classEmptyHint = document.getElementById("classEmptyHint");
    els.classStudentDetailCard = document.getElementById("classStudentDetailCard");
    els.addStudentForm = document.getElementById("addStudentForm");
    els.addStudentClassId = document.getElementById("addStudentClassId");
    els.addStudentNo = document.getElementById("addStudentNo");
    els.addStudentName = document.getElementById("addStudentName");
    els.editClassForm = document.getElementById("editClassForm");
    els.editClassId = document.getElementById("editClassId");
    els.editClassSubject = document.getElementById("editClassSubject");
    els.editClassRoom = document.getElementById("editClassRoom");
    els.editClassGrade = document.getElementById("editClassGrade");
    els.editClassClassNum = document.getElementById("editClassClassNum");
    els.editClassArea = document.getElementById("editClassArea");
    els.teacherTimetableHost = document.getElementById("teacherTimetableHost");
    els.btnSaveTimetable = document.getElementById("btnSaveTimetable");
    els.siClassSelect = document.getElementById("siClassSelect");
    els.studentIndividualListView = document.getElementById("studentIndividualListView");
    els.studentIndividualDetailView = document.getElementById("studentIndividualDetailView");
    els.studentIndividualButtonHost = document.getElementById("studentIndividualButtonHost");
    els.studentIndividualEmpty = document.getElementById("studentIndividualEmpty");
    els.studentIndividualDetailHost = document.getElementById("studentIndividualDetailHost");
    els.perfSubjectSelect = document.getElementById("perfSubjectSelect");
    els.perfCreateCard = document.getElementById("perfCreateCard");
    els.perfCreateHint = document.getElementById("perfCreateHint");
    els.perfAssessmentAddForm = document.getElementById("perfAssessmentAddForm");
    els.perfAssessmentTitle = document.getElementById("perfAssessmentTitle");
    els.perfAssessmentMaxScore = document.getElementById("perfAssessmentMaxScore");
    els.perfAssessmentDescription = document.getElementById("perfAssessmentDescription");
    els.perfAssessmentSaveBtn = document.getElementById("perfAssessmentSaveBtn");
    els.perfAssessmentListHost = document.getElementById("perfAssessmentListHost");
    els.perfAssessmentEmpty = document.getElementById("perfAssessmentEmpty");
    els.perfAssessmentDetailForm = document.getElementById("perfAssessmentDetailForm");
    els.perfAssessmentDetailId = document.getElementById("perfAssessmentDetailId");
    els.perfAssessmentDetailModalTitle = document.getElementById("perfAssessmentDetailModalTitle");
    els.perfAssessmentDetailMaxScore = document.getElementById("perfAssessmentDetailMaxScore");
    els.perfAssessmentDetailDescription = document.getElementById("perfAssessmentDetailDescription");
    els.perfAssessmentDetailDeleteBtn = document.getElementById("perfAssessmentDetailDeleteBtn");
    els.perfUploadClassSelect = document.getElementById("perfUploadClassSelect");
    els.perfUploadAssessmentSelect = document.getElementById("perfUploadAssessmentSelect");
    els.perfBulkPdfInput = document.getElementById("perfBulkPdfInput");
    els.perfPdfMeta = document.getElementById("perfPdfMeta");
    els.perfPageAssignHost = document.getElementById("perfPageAssignHost");
    els.perfSegmentSaveActions = document.getElementById("perfSegmentSaveActions");
    els.perfSaveSegmentsBtn = document.getElementById("perfSaveSegmentsBtn");
    els.perfClearPdfBtn = document.getElementById("perfClearPdfBtn");
    els.perfUploadCard = document.getElementById("perfUploadCard");
    els.activitySubjectSelect = document.getElementById("activitySubjectSelect");
    els.activityCreateCard = document.getElementById("activityCreateCard");
    els.activityCreateHint = document.getElementById("activityCreateHint");
    els.activityAddForm = document.getElementById("activityAddForm");
    els.activityTitle = document.getElementById("activityTitle");
    els.activityDescription = document.getElementById("activityDescription");
    els.activitySaveBtn = document.getElementById("activitySaveBtn");
    els.activityListHost = document.getElementById("activityListHost");
    els.activityEmpty = document.getElementById("activityEmpty");
    els.activityDetailForm = document.getElementById("activityDetailForm");
    els.activityDetailId = document.getElementById("activityDetailId");
    els.activityDetailModalTitle = document.getElementById("activityDetailModalTitle");
    els.activityDetailDescription = document.getElementById("activityDetailDescription");
    els.activityDetailDeleteBtn = document.getElementById("activityDetailDeleteBtn");
    els.activityBulkCard = document.getElementById("activityBulkCard");
    els.activityBulkPdfInput = document.getElementById("activityBulkPdfInput");
    els.activityBulkPdfMeta = document.getElementById("activityBulkPdfMeta");
    els.activityPageAssignHost = document.getElementById("activityPageAssignHost");
    els.activitySegmentSaveActions = document.getElementById("activitySegmentSaveActions");
    els.activitySaveSegmentsBtn = document.getElementById("activitySaveSegmentsBtn");
    els.activityClearBulkPdfBtn = document.getElementById("activityClearBulkPdfBtn");
    els.activityRecordCard = document.getElementById("activityRecordCard");
    els.activityRecordClassSelect = document.getElementById("activityRecordClassSelect");
    els.activityRecordActivitySelect = document.getElementById("activityRecordActivitySelect");
    els.activityStudentRecordsHost = document.getElementById("activityStudentRecordsHost");
    els.portfolioClassSelect = document.getElementById("portfolioClassSelect");
    els.pfInputStatusHost = document.getElementById("pfInputStatusHost");
    els.pfStatusFilterIncomplete = document.getElementById("pfStatusFilterIncomplete");
    els.pfStudentListHost = document.getElementById("pfStudentListHost");
    els.pfStudentRowsHost = document.getElementById("pfStudentRowsHost");
    els.pfSelectAllCb = document.getElementById("pfSelectAllCb");
    els.pfIncPerformance = document.getElementById("pfIncPerformance");
    els.pfIncActivity = document.getElementById("pfIncActivity");
    els.pfIncObservations = document.getElementById("pfIncObservations");
    els.pfIncReview = document.getElementById("pfIncReview");
    els.btnPortfolioPdf = document.getElementById("btnPortfolioPdf");
    els.btnPortfolioAiPromptView = document.getElementById("btnPortfolioAiPromptView");
    els.portfolioAiPromptText = document.getElementById("portfolioAiPromptText");
    els.btnCopyPortfolioAiPrompt = document.getElementById("btnCopyPortfolioAiPrompt");
    els.calEvBackdrop = document.getElementById("calEvBackdrop");
    els.calEvPopover = document.getElementById("calEvPopover");
    els.calEvForm = document.getElementById("calEvForm");
    els.calEvCancel = document.getElementById("calEvCancel");
    els.calEvDelete = document.getElementById("calEvDelete");
  }

  function init() {
    cacheElements();
    ensureDashboard();
    bindClassStudentDetailEvents();
    bindStudentIndividualEvents();
    bindHomeCalendarEvents();
    bindEvents();
    syncUiClassIds();
    window.addEventListener("storage", function (ev) {
      if (ev.key !== STORAGE_KEY || ev.newValue == null) return;
      var parsed = safeParse(ev.newValue, null);
      if (!parsed) return;
      state = normalizeLoadedState(parsed);
      renderAll();
      toast("다른 탭에서 데이터가 바뀌어 화면을 맞춰 두었습니다.");
    });
    migrateLegacyPdfBlobsToIdb()
      .catch(function () {})
      .then(function () {
        compactLocalStorageFromMemory();
      })
      .catch(function () {})
      .then(function () {
        renderAll();
      });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
