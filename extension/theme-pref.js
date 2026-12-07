/* 테마 설정(ui:theme)을 설정·작업공간·팝업 화면에도 적용한다. 밝게·어둡게는 그대로, 자동·PC 설정은 윈도우 설정을 따른다 */
(() => {
  const apply = (v) => {
    if (v === 'light' || v === 'dark') document.documentElement.dataset.theme = v;
    else delete document.documentElement.dataset.theme;
  };
  try {
    chrome.storage.local.get('ui:theme').then((got) => apply(got['ui:theme'])).catch(() => {});
    chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes['ui:theme']) apply(changes['ui:theme'].newValue); });
  } catch { /* 저장소를 못 읽으면 윈도우 설정을 따른다 */ }
})();
