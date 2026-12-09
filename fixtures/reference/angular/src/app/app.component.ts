import { Component, computed, effect, signal } from "@angular/core";
import { TodosComponent } from "./todos.component";

const DARK_MODE_KEY = "dark-mode";

@Component({
  selector: "app-root",
  imports: [TodosComponent],
  templateUrl: "./app.component.html",
})
export class AppComponent {
  readonly count = signal(0);
  readonly countLabel = computed(() => `Count: ${this.count()}`);
  readonly dark = signal(localStorage.getItem(DARK_MODE_KEY) === "on");

  constructor() {
    effect(() => {
      const dark = this.dark();
      document.documentElement.classList.toggle("dark", dark);
      localStorage.setItem(DARK_MODE_KEY, dark ? "on" : "off");
    });
  }
}
