FROM public.ecr.aws/lambda/python:3.12

COPY solver/requirements.txt ${LAMBDA_TASK_ROOT}/requirements.txt
RUN pip install --no-cache-dir -r ${LAMBDA_TASK_ROOT}/requirements.txt

COPY core ${LAMBDA_TASK_ROOT}/core
COPY solver ${LAMBDA_TASK_ROOT}/solver

CMD ["solver.handler.lambda_handler"]
