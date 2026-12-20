impl CoreServices {
    fn legacy_request(
        &self,
        caller: &str,
        operation: &str,
        payload: &Value,
    ) -> CoreResult<Option<Value>> {
        let caller = if caller == "official.calendar" {
            "official.task-list"
        } else {
            caller
        };

        if operation.starts_with("taskList.") {
            return self
                .task_list_request(caller, operation, payload.clone())
                .map(Some);
        }

        match operation {
            "calendar.complete" => self
                .task_list_request(caller, "taskList.complete", payload.clone())
                .map(|task| Some(json!({"task":task,"nextTask":null}))),

            "calendar.schedule" => self.schedule_calendar_task(caller, payload).map(Some),

            _ => Ok(None),
        }
    }
}
