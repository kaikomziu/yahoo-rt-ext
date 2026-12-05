// 使い方のページ：今の版を表示する
try {
  document.getElementById("ver").textContent = `今の版：v${chrome.runtime.getManifest().version}`;
} catch {
  // 拡張の外で開いたときは何もしない
}
