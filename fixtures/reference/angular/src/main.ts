import { provideZonelessChangeDetection } from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import { AppComponent } from "./app/app.component";

bootstrapApplication(AppComponent, { providers: [provideZonelessChangeDetection()] })
  .then(() => console.info("reference app ready"))
  .catch((error: unknown) => console.error(error));
