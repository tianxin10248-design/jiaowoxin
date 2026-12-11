import asyncio
from importlib.util import find_spec


OPENJIUWEN_AVAILABLE = find_spec("openjiuwen") is not None
_sdk_import_error = None
if OPENJIUWEN_AVAILABLE:
    try:
        from openjiuwen.core.runner import Runner
        from openjiuwen.core.workflow import (
            End, Start, Workflow, WorkflowCard, WorkflowComponent, WorkflowExecutionState,
        )
    except ImportError as exc:
        _sdk_import_error = exc


class BookingWorkflowError(RuntimeError):
    pass


def run_booking_workflow(read_schedule, generate_reply):
    """Run the read-only booking conversation through openJiuwen Agent Core."""
    if not OPENJIUWEN_AVAILABLE or _sdk_import_error is not None:
        raise BookingWorkflowError("Unable to import openJiuwen") from _sdk_import_error
    return asyncio.run(run_readonly_workflow(read_schedule, generate_reply))


def run_support_workflow(generate_reply):
    """Use the existing framework without logging conversation text in its state."""
    if not OPENJIUWEN_AVAILABLE or _sdk_import_error is not None:
        raise BookingWorkflowError("Unable to import openJiuwen") from _sdk_import_error
    return asyncio.run(run_readonly_workflow(
        lambda: {}, lambda _: generate_reply(),
        workflow_id="jiaowoxin-support", name="交我心支持对话",
    ))


async def run_readonly_workflow(read_context, generate_reply, *, workflow_id="jiaowoxin-booking", name="咨询时段查询"):
    # Keep the student's conversation and generated reply out of SDK workflow state.
    response = None
    request_error = None

    class ReadContext(WorkflowComponent):
        async def invoke(self, inputs, session, context=None):
            return {"context": read_context()}

    class GenerateReply(WorkflowComponent):
        async def invoke(self, inputs, session, context=None):
            nonlocal response, request_error
            try:
                response = generate_reply(inputs["context"])
            except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError) as exc:
                request_error = exc
            return {"completed": request_error is None}

    try:
        workflow = Workflow(card=WorkflowCard(
            id=workflow_id, name=name, version="1.0.0",
        ))
        workflow.set_start_comp("start", Start())
        workflow.add_workflow_comp("read", ReadContext())
        workflow.add_workflow_comp(
            "reply", GenerateReply(), inputs_schema={"context": "${read.context}"},
        )
        workflow.set_end_comp("end", End(), inputs_schema={"completed": "${reply.completed}"})
        workflow.add_connection("start", "read")
        workflow.add_connection("read", "reply")
        workflow.add_connection("reply", "end")
        result = await Runner.run_workflow(workflow, inputs={})
    except Exception as exc:
        raise BookingWorkflowError("openJiuwen execution failed") from exc
    if request_error is not None:
        raise request_error
    if result.state != WorkflowExecutionState.COMPLETED or response is None:
        raise BookingWorkflowError("openJiuwen did not complete the reply step")
    return response
