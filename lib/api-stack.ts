import * as cdk from "aws-cdk-lib";
import * as apigateway from "aws-cdk-lib/aws-apigateway";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import { DatabaseInstance, IDatabaseInstance } from "aws-cdk-lib/aws-rds";

import { Construct } from "constructs";
import path from "path";
import { SHARED_LAMBDA_SG_NAME, SHARED_VPC_NAME } from "./config";

export interface ApiStackProps extends cdk.StackProps {
  userPool: cognito.IUserPool;
}

export class ApiStack extends cdk.Stack {
  private readonly db: IDatabaseInstance;
  private readonly dbEnvironment;
  private readonly vpc: ec2.IVpc;
  private readonly lambdaSg: ec2.ISecurityGroup;

  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);

    // Get the name of this stage
    const stageName = cdk.Stage.of(this)?.stageName ?? "default";

    // Get VPC instance
    this.vpc = ec2.Vpc.fromLookup(this, "Vpc", { vpcName: SHARED_VPC_NAME });
    this.lambdaSg = ec2.SecurityGroup.fromLookupByName(
      this,
      "LambdaSg",
      SHARED_LAMBDA_SG_NAME,
      this.vpc,
    );

    // Get database instance for the stage that this is a part of
    this.db = DatabaseInstance.fromLookup(this, "Database", {
      instanceIdentifier: "raser-shared-db",
    });
    this.dbEnvironment = {
      DB_HOST: this.db.dbInstanceEndpointAddress,
      DB_PORT: this.db.dbInstanceEndpointPort,
      DB_NAME: stageName, // use the db associated with the current stage
      DB_USER: "raser_lambda",
      NODE_EXTRA_CA_CERTS: "/var/runtime/ca-cert.pem",
    };

    const authorizer = new apigateway.CognitoUserPoolsAuthorizer(
      this,
      "RaserAuthorizer",
      { cognitoUserPools: [props.userPool] },
    );

    // Declare tutorial-api API gateway
    const api = new apigateway.RestApi(this, "RaserApi", {
      restApiName: `${stageName.toLowerCase()}-RaserApi`,

      defaultMethodOptions: {
        authorizer,
        authorizationType: apigateway.AuthorizationType.COGNITO,
      },

      // Enable CORS for all methods and all origins on all resources in the API
      defaultCorsPreflightOptions: {
        allowOrigins: apigateway.Cors.ALL_ORIGINS,
        allowMethods: apigateway.Cors.ALL_METHODS,
      },

      // Make URLs end in /api/ instead of /prod/
      deployOptions: { stageName: "api" },
    });

    api.addGatewayResponse("Default4xx", {
      type: apigateway.ResponseType.DEFAULT_4XX,
      responseHeaders: { "Access-Control-Allow-Origin": "'*'" },
    });
    api.addGatewayResponse("Default5xx", {
      type: apigateway.ResponseType.DEFAULT_5XX,
      responseHeaders: { "Access-Control-Allow-Origin": "'*'" },
    });

    const echoFunction = new NodejsFunction(this, "Echo", {
      runtime: lambda.Runtime.NODEJS_22_X,
      entry: path.join(__dirname, "..", "lambda", "echo.ts"),
    });

    // /echo/{quantity}
    const echoResource = api.root.addResource("echo").addResource("{quantity}");
    echoResource.addMethod(
      "POST",
      new apigateway.LambdaIntegration(echoFunction),
      { authorizationType: apigateway.AuthorizationType.NONE }, // public
    );

    // /account/setup and /account/access
    const accountResource = api.root.addResource("account");

    const setupAccountFunction = this.createLambda({
      id: "SetupAccount",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "account",
        "setup-account.ts",
      ),
      dbAccess: true,
    });

    accountResource
      .addResource("setup")
      .addMethod(
        "POST",
        new apigateway.LambdaIntegration(setupAccountFunction),
      );

    const getAccountAccessFunction = this.createLambda({
      id: "GetAccountAccess",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "account",
        "get-account-access.ts",
      ),
      dbAccess: true,
    });

    accountResource
      .addResource("access")
      .addMethod(
        "GET",
        new apigateway.LambdaIntegration(getAccountAccessFunction),
      );

    const listJournalsFunction = this.createLambda({
      id: "ListJournals",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "journals",
        "list-journals.ts",
      ),
      dbAccess: true,
    });

    // /journals
    const journalsResource = api.root.addResource("journals");
    journalsResource.addMethod(
      "GET",
      new apigateway.LambdaIntegration(listJournalsFunction),
    );

    const getJournalFunction = this.createLambda({
      id: "GetJournal",
      entry: path.join(__dirname, "..", "lambda", "journals", "get-journal.ts"),
      dbAccess: true,
    });

    // /journals/{journalID}
    const journalsJournalIDResource =
      journalsResource.addResource("{journalID}");
    journalsJournalIDResource.addMethod(
      "GET",
      new apigateway.LambdaIntegration(getJournalFunction),
    );

    // POST /journals
    const createJournalFunction = this.createLambda({
      id: "CreateJournal",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "journals",
        "create-journal.ts",
      ),
      dbAccess: true,
    });
    journalsResource.addMethod(
      "POST",
      new apigateway.LambdaIntegration(createJournalFunction),
    );

    const createIssueFunction = this.createLambda({
      id: "CreateIssue",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "journals",
        "create-issue.ts",
      ),
      dbAccess: true,
    });

    // /journals/{journalID}/issues
    const journalsJournalIDIssueResource =
      journalsJournalIDResource.addResource("issues");
    journalsJournalIDIssueResource.addMethod(
      "POST",
      new apigateway.LambdaIntegration(createIssueFunction),
    );

    const withdrawJournalFunction = this.createLambda({
      id: "WithdrawJournal",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "journals",
        "withdraw-journal.ts",
      ),
      dbAccess: true,
    });

    // /journals/{journalID}/withdraw
    const journalsJournalIDWithdrawResource =
      journalsJournalIDResource.addResource("withdraw");
    journalsJournalIDWithdrawResource.addMethod(
      "POST",
      new apigateway.LambdaIntegration(withdrawJournalFunction),
    );

    const issuesResource = api.root.addResource("issues");
    // TODO: insert POST /issues (CreateIssue) here

    const getIssueFunction = this.createLambda({
      id: "GetIssue",
      entry: path.join(__dirname, "..", "lambda", "issues", "get-issue.ts"),
      dbAccess: true,
    });

    // /issues/{issueId}
    const issuesIssueIDResource = issuesResource.addResource("{issueID}");
    issuesIssueIDResource.addMethod(
      "GET",
      new apigateway.LambdaIntegration(getIssueFunction),
    );

    const deleteIssueFunction = this.createLambda({
      id: "DeleteIssue",
      entry: path.join(__dirname, "..", "lambda", "issues", "delete-issue.ts"),
      dbAccess: true,
    });

    issuesIssueIDResource.addMethod(
      "DELETE",
      new apigateway.LambdaIntegration(deleteIssueFunction),
    );

    // Get the name of this stage and print a creation message. This is printed whenever
    // this stage is deployed
    new cdk.CfnOutput(this, "CreationMessage", {
      value: `Created ApiStack for stage '${stageName}'`,
    });

    // paper endpoints, issues #21-23
    const addPaperFunction = this.createLambda({
      id: "AddPaper",
      entry: path.join(__dirname, "..", "lambda", "papers", "add-paper.ts"),
      dbAccess: true,
    });

    // /issues/{issueID}/papers
    const issuesIssueIDPapersResource =
      issuesIssueIDResource.addResource("papers");
    issuesIssueIDPapersResource.addMethod(
      "POST",
      new apigateway.LambdaIntegration(addPaperFunction),
    );

    const viewPaperFunction = this.createLambda({
      id: "ViewPaper",
      entry: path.join(__dirname, "..", "lambda", "papers", "view-paper.ts"),
      dbAccess: true,
    });

    // /papers/{paperID}
    const papersResource = api.root.addResource("papers");
    const papersPaperIDResource = papersResource.addResource("{paperID}");
    papersPaperIDResource.addMethod(
      "GET",
      new apigateway.LambdaIntegration(viewPaperFunction),
    );

    const closePaperFunction = this.createLambda({
      id: "ClosePaper",
      entry: path.join(__dirname, "..", "lambda", "papers", "close-paper.ts"),
      dbAccess: true,
    });

    const withdrawPaperFunction = this.createLambda({
      id: "WithdrawPaper",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "papers",
        "withdraw-paper.ts",
      ),
      dbAccess: true,
    });

    // /papers/{paperID}/close
    const papersPaperIDCloseResource =
      papersPaperIDResource.addResource("close");
    papersPaperIDCloseResource.addMethod(
      "POST",
      new apigateway.LambdaIntegration(closePaperFunction),
    );

    const createReviewFunction = this.createLambda({
      id: "CreateReview",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "reviews",
        "create-review.ts",
      ),
      dbAccess: true,
    });

    // /papers/{paperID}/reviews
    const papersPaperIDReviewsResource =
      papersPaperIDResource.addResource("reviews");
    papersPaperIDReviewsResource.addMethod(
      "POST",
      new apigateway.LambdaIntegration(createReviewFunction),
    );

    // /papers/{paperID}/withdraw
    const papersPaperIDWithdrawResource =
      papersPaperIDResource.addResource("withdraw");
    papersPaperIDWithdrawResource.addMethod(
      "POST",
      new apigateway.LambdaIntegration(withdrawPaperFunction),
    );

    // RUBRIC ENDPOINTS
    const rubricsResource = api.root.addResource("rubrics");

    const listRubricsFunction = this.createLambda({
      id: "ListRubric",
      entry: path.join(__dirname, "..", "lambda", "rubrics", "list-rubrics.ts"),
      dbAccess: true,
    });

    // GET /rubrics/
    rubricsResource.addMethod(
      "GET",
      new apigateway.LambdaIntegration(listRubricsFunction),
    );

    // GET /rubrics/by-designer
    const listRubricsByDesignerFunction = this.createLambda({
      id: "ListRubrisByDesigner",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "rubrics",
        "get-rubric-by-designer.ts",
      ),
      dbAccess: true,
    });

    const rubricsByDesignerResource =
      rubricsResource.addResource("by-designer");

    rubricsByDesignerResource.addMethod(
      "GET",
      new apigateway.LambdaIntegration(listRubricsByDesignerFunction),
    );

    const createRubricFunction = this.createLambda({
      id: "CreateRubric",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "rubrics",
        "create-rubric.ts",
      ),
      dbAccess: true,
    });

    // POST /rubrics
    rubricsResource.addMethod(
      "POST",
      new apigateway.LambdaIntegration(createRubricFunction),
    );

    const deleteRubricFunction = this.createLambda({
      id: "DeleteRubric",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "rubrics",
        "delete-rubric.ts",
      ),
      dbAccess: true,
    });

    // /rubrics/{rubricID}
    const rubricsRubricIDResource = rubricsResource.addResource("{rubricID}");

    rubricsRubricIDResource.addMethod(
      "DELETE",
      new apigateway.LambdaIntegration(deleteRubricFunction),
    );

    const editRubricFunction = this.createLambda({
      id: "EditRubric",
      entry: path.join(__dirname, "..", "lambda", "rubrics", "edit-rubric.ts"),
      dbAccess: true,
    });

    // PATCH /rubrics/{rubricID}
    rubricsRubricIDResource.addMethod(
      "PATCH",
      new apigateway.LambdaIntegration(editRubricFunction),
    );

    const getRubricsFunction = this.createLambda({
      id: "GetRubric",
      entry: path.join(__dirname, "..", "lambda", "rubrics", "get-rubrics.ts"),
      dbAccess: true,
    });

    // GET /rubrics/{rubricID}
    rubricsRubricIDResource.addMethod(
      "GET",
      new apigateway.LambdaIntegration(getRubricsFunction),
    );

    const deprecateRubricFunction = this.createLambda({
      id: "DeprecateRubric",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "rubrics",
        "deprecate-rubric.ts",
      ),
      dbAccess: true,
    });

    // POST /rubrics/{rubricID}/deprecate
    const rubricsRubricIDDeprecate =
      rubricsRubricIDResource.addResource("deprecate");
    rubricsRubricIDDeprecate.addMethod(
      "POST",
      new apigateway.LambdaIntegration(deprecateRubricFunction),
    );

    const publishRubricFunction = this.createLambda({
      id: "PublishRubric",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "rubrics",
        "publish-rubric.ts",
      ),
      dbAccess: true,
    });

    // POST /rubrics/{rubricID}/publish
    const rubricsRubricIDPublish =
      rubricsRubricIDResource.addResource("publish");

    rubricsRubricIDPublish.addMethod(
      "POST",
      new apigateway.LambdaIntegration(publishRubricFunction),
    );

    const duplicateRubricFunction = this.createLambda({
      id: "DuplicateRubric",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "rubrics",
        "duplicate-rubric.ts",
      ),
      dbAccess: true,
    });

    // POST /rubrics/{rubricID}/duplicate
    const rubricsRubricIDDuplicate =
      rubricsRubricIDResource.addResource("duplicate");
    rubricsRubricIDDuplicate.addMethod(
      "POST",
      new apigateway.LambdaIntegration(duplicateRubricFunction),
    );
    // QUESTION ENDPOINTS

    const createQuestionFunction = this.createLambda({
      id: "CreateQuestion",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "questions",
        "create-question.ts",
      ),
      dbAccess: true,
    });

    // POST /rubrics/{rubricID}/questions
    const rubricsQuestionsResource =
      rubricsRubricIDResource.addResource("questions");

    rubricsQuestionsResource.addMethod(
      "POST",
      new apigateway.LambdaIntegration(createQuestionFunction),
    );

    const deleteQuestionFunction = this.createLambda({
      id: "DeleteQuestion",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "questions",
        "delete-question.ts",
      ),
      dbAccess: true,
    });

    const editQuestionFunction = this.createLambda({
      id: "EditQuestion",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "questions",
        "edit-question.ts",
      ),
      dbAccess: true,
    });

    const rubricQuestionResource = rubricsQuestionsResource
      .addResource("{section}")
      .addResource("{index}");

    // DELETE /rubrics/{rubricID}/questions

    rubricQuestionResource.addMethod(
      "DELETE",
      new apigateway.LambdaIntegration(deleteQuestionFunction),
    );

    // PATCH /rubrics/{rubricID}/questions

    rubricQuestionResource.addMethod(
      "PATCH",
      new apigateway.LambdaIntegration(editQuestionFunction),
    );

    // /reviews/{reviewID}
    const reviewsResource = api.root.addResource("reviews");
    const reviewsReviewIDResource = reviewsResource.addResource("{reviewID}");

    // GET /reviews/{reviewID}
    const readReviewFunction = this.createLambda({
      id: "ReadReview",
      entry: path.join(__dirname, "..", "lambda", "reviews", "get-review.ts"),
      dbAccess: true,
    });

    // DEPRECATED
    // const readIncompleteReviewFunction = this.createLambda({
    //   id: "ReadIncompleteReview",
    //   entry: path.join(
    //     __dirname,
    //     "..",
    //     "lambda",
    //     "reviews",
    //     "get-incomplete-review.ts",
    //   ),
    //   dbAccess: true,
    // });

    reviewsReviewIDResource.addMethod(
      "GET",
      new apigateway.LambdaIntegration(readReviewFunction),
    );

    // DELETE /reviews/{reviewID}
    const unassignReviewerFunction = this.createLambda({
      id: "UnassignReviewer",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "reviews",
        "delete-review.ts",
      ),
      dbAccess: true,
    });

    reviewsReviewIDResource.addMethod(
      "DELETE",
      new apigateway.LambdaIntegration(unassignReviewerFunction),
    );

    // POST /reviews/{reviewID}/complete
    const completeReviewFunction = this.createLambda({
      id: "CompleteReview",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "reviews",
        "complete-review.ts",
      ),
      dbAccess: true,
    });

    const reviewsReviewIDCompleteResource =
      reviewsReviewIDResource.addResource("complete");
    reviewsReviewIDCompleteResource.addMethod(
      "POST",
      new apigateway.LambdaIntegration(completeReviewFunction),
      { authorizationType: apigateway.AuthorizationType.NONE }, // public, uses the review's pin instead
    );

    // PATCH /reviews/{reviewID}
    const saveReviewFunction = this.createLambda({
      id: "SaveReview",
      entry: path.join(__dirname, "..", "lambda", "reviews", "save-review.ts"),
      dbAccess: true,
    });

    reviewsReviewIDResource.addMethod(
      "PATCH",
      new apigateway.LambdaIntegration(saveReviewFunction),
      { authorizationType: apigateway.AuthorizationType.NONE },
    );

    // POST /reviews/{reviewID}/access
    const accessReviewFunction = this.createLambda({
      id: "AccessReview",
      entry: path.join(
        __dirname,
        "..",
        "lambda",
        "reviews",
        "access-review.ts",
      ),
      dbAccess: true,
    });

    const reviewsReviewIDAccessResource =
      reviewsReviewIDResource.addResource("access");
    reviewsReviewIDAccessResource.addMethod(
      "POST",
      new apigateway.LambdaIntegration(accessReviewFunction),
      { authorizationType: apigateway.AuthorizationType.NONE }, // public
    );
  }

  private createLambda({
    id,
    entry,
    dbAccess = false,
  }: {
    id: string;
    entry: string;
    dbAccess?: boolean;
  }): NodejsFunction {
    // Include database props if the lambda needs access to the database
    const dbProps = dbAccess
      ? {
          environment: this.dbEnvironment,
          vpc: this.vpc,
          vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
          securityGroups: [this.lambdaSg],
        }
      : {};

    const fn = new NodejsFunction(this, id, {
      runtime: lambda.Runtime.NODEJS_22_X,
      timeout: cdk.Duration.seconds(15),
      entry,
      ...dbProps,
    });

    // Grant this function permission to connect to the database
    if (dbAccess) {
      this.db.grantConnect(fn, this.dbEnvironment.DB_USER);
    }

    return fn;
  }
}
