const test = require('node:test');
const assert = require('node:assert/strict');
const xlsx = require('xlsx');
const { convertAttachments, attachmentContext } = require('../attachments');

test('converts Excel sheets to Markdown and provides them only to Planner', async () => {
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([['Yêu cầu', 'A|B']]), 'Tiêu chí');
  for (const bookType of ['xls', 'xlsx']) {
    const data = xlsx.write(workbook, { type: 'buffer', bookType }).toString('base64');
    const attachments = await convertAttachments([{ name: 'test.' + bookType, data }]);
    assert.match(attachments[0].markdown, /### Tiêu chí/);
    assert.ok(attachments[0].markdown.includes('| Yêu cầu | A\\|B |'));
    assert.match(attachmentContext({ attachments }, 'planner'), /Yêu cầu/);
    assert.equal(attachmentContext({ attachments }, 'coder'), '');
  }
});

test('rejects unsupported attachment formats', async () => {
  await assert.rejects(convertAttachments([{ name: 'macro.xlsm', data: 'AAAA' }]), /Định dạng không hỗ trợ/);
});
