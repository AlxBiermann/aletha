package domain

import "strings"

const EmptyTodoMessage = "Enter a todo first"

type Health struct {
	OK bool `json:"ok"`
}

func CurrentHealth() Health {
	return Health{OK: true}
}

func NewTodo(input string) (todo, problem string) {
	todo = strings.TrimSpace(input)
	if todo == "" {
		return "", EmptyTodoMessage
	}
	return todo, ""
}
