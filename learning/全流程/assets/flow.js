/* 全流程笔记共享脚本：子环节展开（沿用 03 页）。页面不依赖脚本也能逐层浏览。 */

(function () {
  document.documentElement.classList.remove('no-js');
  function sync(d) {
    document.querySelectorAll('.sf-step[aria-controls="' + d.id + '"]').forEach(function (b) {
      b.setAttribute('aria-expanded', d.open ? 'true' : 'false');
    });
    var node = d.closest('.node'), all = node && node.querySelector('.sf-all');
    if (all) {
      var closed = Array.prototype.some.call(node.querySelectorAll('details.sub'), function (x) { return !x.open; });
      all.textContent = closed ? '全部展开' : '全部收起';
    }
  }
  document.querySelectorAll('details.sub').forEach(function (d) {
    d.addEventListener('toggle', function () { sync(d); });
  });
  document.querySelectorAll('.sf-step').forEach(function (b) {
    b.addEventListener('click', function () {
      var d = document.getElementById(b.getAttribute('aria-controls'));
      d.open = !d.open;
      sync(d);
      if (d.open) { d.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    });
  });
  document.querySelectorAll('.sf-all').forEach(function (b) {
    b.addEventListener('click', function () {
      var ds = document.querySelectorAll('#' + b.dataset.scope + ' details.sub');
      var open = Array.prototype.some.call(ds, function (d) { return !d.open; });
      ds.forEach(function (d) { d.open = open; sync(d); });
    });
  });
  function openHash() {
    var d = location.hash && document.getElementById(location.hash.slice(1));
    if (d && d.matches('details.sub')) { d.open = true; sync(d); d.scrollIntoView({ block: 'start' }); }
  }
  window.addEventListener('hashchange', openHash);
  openHash();

  // 给每个表格单元格补列名，窄容器里竖排时显示
  document.querySelectorAll('.table-wrap table').forEach(function (tb) {
    var heads = Array.prototype.map.call(tb.querySelectorAll('thead th'), function (th) { return th.textContent.trim(); });
    tb.querySelectorAll('tbody tr').forEach(function (tr) {
      Array.prototype.forEach.call(tr.children, function (td, i) {
        if (!td.hasAttribute('data-label') && heads[i]) td.setAttribute('data-label', heads[i]);
      });
    });
  });
})();
