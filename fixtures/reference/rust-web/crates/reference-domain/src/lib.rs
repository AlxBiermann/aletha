use std::fmt;

#[must_use]
pub const fn healthy() -> bool {
    true
}

#[derive(Debug, PartialEq, Eq)]
pub struct EmptyTodo;

impl fmt::Display for EmptyTodo {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Enter a todo first")
    }
}

pub fn new_todo(input: &str) -> Result<&str, EmptyTodo> {
    match input.trim() {
        "" => Err(EmptyTodo),
        todo => Ok(todo),
    }
}

#[cfg(test)]
mod tests {
    use super::{EmptyTodo, healthy, new_todo};

    #[test]
    fn reports_healthy() {
        assert!(healthy());
    }

    #[test]
    fn trims_a_todo() {
        assert_eq!(new_todo("  Buy milk \n"), Ok("Buy milk"));
    }

    #[test]
    fn refuses_an_empty_todo_with_the_message_the_page_shows() {
        assert_eq!(new_todo(" \t"), Err(EmptyTodo));
        assert_eq!(EmptyTodo.to_string(), "Enter a todo first");
    }
}
