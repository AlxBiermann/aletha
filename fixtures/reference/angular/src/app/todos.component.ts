import { Component, signal } from "@angular/core";

@Component({
  selector: "app-todos",
  template: `
    <section aria-label="Todos">
      <h2>Todos</h2>
      <form (submit)="add($event)">
        <label for="new-todo">New todo</label>
        <input #input id="new-todo" [value]="text()" (input)="text.set(input.value)" />
        <button type="submit">Add</button>
      </form>
      @if (error() !== "") {
        <p role="alert">{{ error() }}</p>
      }
      <ul>
        @for (todo of todos(); track $index) {
          <li>{{ todo }}</li>
        }
      </ul>
    </section>
  `,
})
export class TodosComponent {
  readonly todos = signal<string[]>([]);
  readonly text = signal("");
  readonly error = signal("");

  add(event: SubmitEvent): void {
    event.preventDefault();
    const todo = this.text().trim();
    if (todo === "") {
      this.error.set("Enter a todo first");
      return;
    }
    this.todos.update((list) => [...list, todo]);
    this.text.set("");
    this.error.set("");
  }
}
