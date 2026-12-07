/* 확인창: 브라우저 기본 alert/confirm 대신 화면 안에서 같은 디자인으로 띄운다. await TSDialog.confirm({ title, message, ok, cancel }) → true/false */
window.TSDialog = {
  confirm({ title = '', message = '', ok = '확인', cancel = '취소' } = {}) {
    return new Promise((resolve) => {
      const opener = document.activeElement;
      const back = document.createElement('div');
      back.className = 'ts-modal-back';
      const box = document.createElement('div');
      box.className = 'ts-modal';
      box.setAttribute('role', 'alertdialog');
      box.setAttribute('aria-modal', 'true');
      const h = document.createElement('h2');
      h.textContent = title;
      h.id = 'ts-modal-title';
      box.setAttribute('aria-labelledby', h.id);
      const p = document.createElement('p');
      p.textContent = message;
      const row = document.createElement('div');
      row.className = 'ts-modal-actions';
      const no = document.createElement('button');
      no.type = 'button'; no.className = 'btn'; no.textContent = cancel;
      const yes = document.createElement('button');
      yes.type = 'button'; yes.className = 'btn main'; yes.textContent = ok;
      row.append(no, yes);
      box.append(...(title ? [h] : []), p, row);
      back.append(box);
      const done = (v) => {
        document.removeEventListener('keydown', onKey, true);
        back.remove();
        try { opener?.focus?.(); } catch { /* 이전 칸이 사라진 경우 */ }
        resolve(v);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
        else if (e.key === 'Tab') { e.preventDefault(); (document.activeElement === no ? yes : no).focus(); }
      };
      no.addEventListener('click', () => done(false));
      yes.addEventListener('click', () => done(true));
      back.addEventListener('mousedown', (e) => { if (e.target === back) done(false); });
      document.addEventListener('keydown', onKey, true);
      document.body.append(back);
      no.focus(); // 실수로 Enter 를 눌러도 사라지지 않게 취소에 먼저 둔다
    });
  },
};
