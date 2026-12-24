// src/templates/templateEngine.js
const { templateRepo } = require('../db/repository');

/**
 * 변수 치환: {{name}} → 실제값
 * @param {string} str - 원본 문자열
 * @param {Object} variables - { name: '홍길동', date: '2025-01-01' }
 * @returns {string}
 */
function render(str, variables = {}) {
  if (!str) return str;
  return str.replace(/\{\{(\s*\w+\s*)\}\}/g, (_, key) => {
    const k = key.trim();
    return variables[k] !== undefined ? String(variables[k]) : `{{${k}}}`;
  });
}

/**
 * 템플릿 ID 또는 이름으로 불러와서 변수 치환 후 반환
 * @param {number|string} idOrName - 템플릿 ID(숫자) 또는 이름(문자열)
 * @param {Object} variables - 치환할 변수 맵
 * @returns {{ subject, content, html, type }}
 */
function renderTemplate(idOrName, variables = {}) {
  const template =
    typeof idOrName === 'number'
      ? templateRepo.findById(idOrName)
      : templateRepo.findByName(idOrName);

  if (!template) {
    throw new Error(`템플릿을 찾을 수 없습니다: ${idOrName}`);
  }

  // 미제공 변수 검사
  const declared = template.variables || [];
  const missing = declared.filter(v => !(v in variables));
  if (missing.length > 0) {
    throw new Error(`템플릿 변수 누락: ${missing.join(', ')}`);
  }

  return {
    templateId: template.id,
    type: template.type,
    subject: render(template.subject, variables),
    content: render(template.content, variables),
    html: render(template.html, variables),
  };
}

module.exports = { render, renderTemplate };
