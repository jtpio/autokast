const list = document.getElementById('tasks');
const count = document.getElementById('count');
let tasks = [];

function render() {
  list.replaceChildren(
    ...tasks.map((task) => {
      const item = document.createElement('li');
      item.className = task.done ? 'done' : '';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = task.done;
      box.addEventListener('change', () => {
        task.done = box.checked;
        render();
      });
      const label = document.createElement('span');
      label.textContent = task.title;
      item.append(box, label);
      return item;
    }),
  );
  const left = tasks.filter((task) => !task.done).length;
  count.textContent = `${left} of ${tasks.length} left`;
}

document.getElementById('add').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = document.getElementById('title');
  if (input.value.trim()) {
    tasks.push({ title: input.value.trim(), done: false });
    input.value = '';
    render();
  }
});

// tasks.txt has one task on each line. A line that starts with "x " is a done task.
const text = await (await fetch('tasks.txt')).text();
tasks = text
  .split('\n')
  .filter((line) => line.trim())
  .map((line) => ({ title: line.replace(/^x /, ''), done: line.startsWith('x ') }));
render();
